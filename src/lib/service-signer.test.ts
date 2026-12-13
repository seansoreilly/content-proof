import { createPrivateKey, sign, verify, createPublicKey } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeKeyPair, stubServerKeys, type TestKeyPair } from "@/test/fixtures";
import { keyIdFromSpkiBase64 } from "@/lib/keyset";

vi.mock("@vercel/oidc", () => ({ getVercelOidcToken: vi.fn(async () => "fake-oidc-token") }));

const FAKE_ISSUER = "iss_fake_for_tests";
const message = Buffer.from("contentproof-log/v1\n0\nabc\n1", "utf8");

function signerFor(pair: TestKeyPair): (bytes: Buffer) => string {
  const key = createPrivateKey({ key: Buffer.from(pair.privateKeyBase64, "base64"), format: "der", type: "pkcs8" });
  return (bytes) => sign(null, bytes, key).toString("base64");
}

function verifies(pair: TestKeyPair, bytes: Buffer, signatureB64url: string): boolean {
  const key = createPublicKey({ key: Buffer.from(pair.publicKeyBase64, "base64"), format: "der", type: "spki" });
  return verify(null, bytes, key, Buffer.from(signatureB64url, "base64url"));
}

/** Configure KMS signing: public key only, no private key in the environment. */
function useKms(pair: TestKeyPair): void {
  vi.stubEnv("ED25519_PRIVATE_KEY", "");
  vi.stubEnv("ED25519_PUBLIC_KEY", pair.publicKeyBase64);
  vi.stubEnv("ED25519_PUBLIC_KEYS_PREVIOUS", "");
  vi.stubEnv("CONTENTPROOF_KMS_ISSUER_ID", FAKE_ISSUER);
  vi.stubEnv("CONTENTPROOF_KMS_BASE_URL", "");
  vi.stubEnv("VERCEL_REGION", "");
}

function kmsAnswers(handler: (body: { message: string }) => Response): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => handler(JSON.parse(String(init.body)) as { message: string }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function loadSigner() {
  vi.resetModules();
  return import("@/lib/service-signer");
}

describe("service signer", () => {
  beforeEach(() => {
    vi.stubEnv("CONTENTPROOF_KMS_ISSUER_ID", "");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("signs with the environment key by default", async () => {
    const pair = stubServerKeys();
    const fetchMock = kmsAnswers(() => new Response("unexpected", { status: 500 }));
    const { signWithServiceKey } = await loadSigner();
    const result = await signWithServiceKey(message);
    expect(result.keyId).toBe(keyIdFromSpkiBase64(pair.publicKeyBase64));
    expect(verifies(pair, message, result.signature)).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("signs through KMS with the function's OIDC token and keeps the app's key id", async () => {
    const pair = makeKeyPair();
    useKms(pair);
    const signRaw = signerFor(pair);
    const fetchMock = kmsAnswers((body) =>
      Response.json({ signature: signRaw(Buffer.from(body.message, "base64")), keyId: "kms-own-id", algorithm: "EdDSA" })
    );
    const { signWithServiceKey } = await loadSigner();
    const result = await signWithServiceKey(message);

    expect(result.keyId).toBe(keyIdFromSpkiBase64(pair.publicKeyBase64));
    expect(verifies(pair, message, result.signature)).toBe(true);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`https://api.vercel.com/v1/kms/issuers/${FAKE_ISSUER}/sign/message`);
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer fake-oidc-token");
    expect(JSON.parse(String(init.body))).toEqual({ message: message.toString("base64") });
  });

  it("uses the regional KMS host when the function knows its region", async () => {
    const pair = makeKeyPair();
    useKms(pair);
    vi.stubEnv("VERCEL_REGION", "syd1");
    const signRaw = signerFor(pair);
    const fetchMock = kmsAnswers((body) => Response.json({ signature: signRaw(Buffer.from(body.message, "base64")) }));
    const { signWithServiceKey } = await loadSigner();
    await signWithServiceKey(message);
    expect(fetchMock.mock.calls[0][0]).toBe(`https://api-syd1.vercel.com/v1/kms/issuers/${FAKE_ISSUER}/sign/message`);
  });

  it("fails closed when KMS signs with a key other than the published one", async () => {
    const published = makeKeyPair();
    useKms(published);
    const signRaw = signerFor(makeKeyPair());
    kmsAnswers((body) => Response.json({ signature: signRaw(Buffer.from(body.message, "base64")) }));
    const { signWithServiceKey, ServiceSigningError } = await loadSigner();
    await expect(signWithServiceKey(message)).rejects.toBeInstanceOf(ServiceSigningError);
    await expect(signWithServiceKey(message)).rejects.toThrow(/does not verify/);
  });

  it("fails closed on an error status, a missing signature or a network failure", async () => {
    useKms(makeKeyPair());
    const { signWithServiceKey } = await loadSigner();
    kmsAnswers(() => new Response("{}", { status: 403 }));
    await expect(signWithServiceKey(message)).rejects.toThrow(/HTTP 403/);
    kmsAnswers(() => Response.json({ keyId: "x" }));
    await expect(signWithServiceKey(message)).rejects.toThrow(/no signature/);
    kmsAnswers(() => Response.json({ signature: "AAAA" }));
    await expect(signWithServiceKey(message)).rejects.toThrow(/does not verify/);
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("connection reset"))));
    await expect(signWithServiceKey(message)).rejects.toThrow(/connection reset/);
  });

  it("needs ED25519_PUBLIC_KEY when KMS signing is configured", async () => {
    vi.stubEnv("ED25519_PUBLIC_KEY", "");
    vi.stubEnv("ED25519_PRIVATE_KEY", "");
    vi.stubEnv("CONTENTPROOF_KMS_ISSUER_ID", FAKE_ISSUER);
    const { signWithServiceKey } = await loadSigner();
    await expect(signWithServiceKey(message)).rejects.toThrow(/ED25519_PUBLIC_KEY/);
  });

  it("publishes keys in production with KMS and no private key in the environment", async () => {
    const pair = makeKeyPair();
    useKms(pair);
    vi.stubEnv("NODE_ENV", "production");
    vi.resetModules();
    const keys = await import("@/lib/keys");
    const keyId = keyIdFromSpkiBase64(pair.publicKeyBase64);
    expect(keys.buildPublicKeysJson().current).toBe(keyId);
    expect(keys.getServicePublicKey().keyId).toBe(keyId);
    expect(() => keys.getSigningKeyPair()).toThrow(/ED25519/);
  });

  it("produces log heads and records that verify against the published key set", async () => {
    const pair = makeKeyPair();
    useKms(pair);
    const signRaw = signerFor(pair);
    kmsAnswers((body) => Response.json({ signature: signRaw(Buffer.from(body.message, "base64")) }));
    vi.resetModules();
    const { buildSignedLogHead } = await import("@/lib/log-head");
    const { createMemoryLogStore } = await import("@/lib/log-store");
    const { verifyLogHead } = await import("@/lib/log-verify");
    const { buildPublicKeysJson } = await import("@/lib/keys");
    const { signFileHash } = await import("@/lib/crypto/ed25519");
    const log = createMemoryLogStore();
    await log.append(await signFileHash("ab".repeat(32), "someone@example.com", 1_760_000_000_000));
    const head = await buildSignedLogHead(log);
    expect(head.size).toBe(1);
    expect(verifyLogHead(head, buildPublicKeysJson())).toBe(true);
  });
});
