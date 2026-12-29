import { beforeEach, describe, expect, it, vi } from "vitest";
import { keyIdFromSpkiBase64, type PublicKeysJson } from "@/lib/keyset";
import productionKeys from "@/lib/production-keys.json";
import { jsonRequest, makeKeyPair, sha256Hex, stubServerKeys, type TestKeyPair } from "@/test/fixtures";

/**
 * What the service publishes against what it signs and accepts, and what
 * happens when a key is missing or unreadable. Throwaway keys only.
 */

async function load() {
  vi.resetModules();
  const wellKnown = await import("@/app/.well-known/public-keys.json/route");
  const verifyRoute = await import("@/app/api/verify/route");
  const { signFileHash } = await import("@/lib/crypto/ed25519");
  const { verifyRecord } = await import("@/lib/crypto/verify");
  return { wellKnown, verifyRoute, signFileHash, verifyRecord };
}

const fileHash = sha256Hex("contents");
const sign = async (): Promise<ReturnType<Awaited<ReturnType<typeof load>>["signFileHash"]>> =>
  (await load()).signFileHash(fileHash, "a@example.com", 1_700_000_000_000);

async function published(): Promise<{ status: number; body: PublicKeysJson & { error?: string } }> {
  const { wellKnown } = await load();
  const res = await wellKnown.GET();
  return { status: res.status, body: (await res.json()) as PublicKeysJson & { error?: string } };
}

beforeEach(() => {
  vi.stubEnv("ED25519_PRIVATE_KEY", "");
  vi.stubEnv("ED25519_PUBLIC_KEY", "");
  vi.stubEnv("ED25519_PUBLIC_KEYS_PREVIOUS", "");
});

describe("published keys", () => {
  it("list every key that can have signed an accepted record, current and previous", async () => {
    const old = stubServerKeys();
    const oldRecord = await sign();
    const current = stubServerKeys();
    vi.stubEnv("ED25519_PUBLIC_KEYS_PREVIOUS", old.publicKeyBase64);
    const currentRecord = await sign();

    const { body } = await published();
    expect(body.current).toBe(keyIdFromSpkiBase64(current.publicKeyBase64));
    const { verifyRoute } = await load();
    for (const [pair, record] of [[current, currentRecord], [old, oldRecord]] as const) {
      expect(record.k).toBe(keyIdFromSpkiBase64(pair.publicKeyBase64));
      expect(body.keys[record.k]?.publicKey).toBe(pair.publicKeyBase64);
      const res = await verifyRoute.POST(jsonRequest("http://t/api/verify", record));
      expect(await res.json()).toMatchObject({ valid: true, keyId: record.k });
    }
  });

  it("are the only keys accepted: a retired key left out of the list no longer verifies", async () => {
    stubServerKeys();
    const oldRecord = await sign();
    stubServerKeys();
    const { verifyRoute } = await load();
    const res = await verifyRoute.POST(jsonRequest("http://t/api/verify", oldRecord));
    expect(await res.json()).toMatchObject({ valid: false, reason: "unknown-key" });
  });

  it("files every pinned production key under the id derived from it", () => {
    const entries = Object.entries(productionKeys.keys);
    for (const [id, entry] of entries) {
      expect(entry.keyId).toBe(id);
      expect(keyIdFromSpkiBase64(entry.publicKey)).toBe(id);
    }
    expect(entries.map(([id]) => id)).toContain(productionKeys.current);
  });
});

describe("missing or malformed keys in production", () => {
  const pair = makeKeyPair();
  const cases: [string, Partial<Record<keyof TestKeyPair, string>>][] = [
    ["no keys", { privateKeyBase64: "", publicKeyBase64: "" }],
    ["no private key", { privateKeyBase64: "" }],
    ["no public key", { publicKeyBase64: "" }],
    ["a malformed private key", { privateKeyBase64: "bm90IGEga2V5" }],
    ["a malformed public key", { publicKeyBase64: "bm90IGEga2V5" }],
  ];

  it.each(cases)("with %s, publishes nothing and signs nothing", async (_name, override) => {
    const keys = { ...pair, ...override };
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("ED25519_PRIVATE_KEY", keys.privateKeyBase64);
    vi.stubEnv("ED25519_PUBLIC_KEY", keys.publicKeyBase64);
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { status, body } = await published();
    expect(status).toBe(503);
    expect(body).toEqual({ error: "Signing keys are not configured" });
    await expect(sign()).rejects.toThrow();
  });

  it("publishes nothing when a previous key is not Base64", async () => {
    stubServerKeys();
    vi.stubEnv("ED25519_PUBLIC_KEYS_PREVIOUS", "not a key!");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await published()).status).toBe(503);
  });

  it("accepts no record under a previous key that decodes but is not a key", async () => {
    stubServerKeys();
    const record = await sign();
    const junk = "bm90IGEga2V5";
    vi.stubEnv("ED25519_PUBLIC_KEYS_PREVIOUS", junk);
    const { verifyRoute } = await load();
    const forged = { ...record, k: keyIdFromSpkiBase64(junk) };
    const res = await verifyRoute.POST(jsonRequest("http://t/api/verify", forged));
    expect(await res.json()).toMatchObject({ valid: false });
  });
});
