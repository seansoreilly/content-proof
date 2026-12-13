import { beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { stubServerKeys } from "@/test/fixtures";

const HASH = "cd".repeat(32);
const DKIM = { email: "jane@example.com", domain: "example.com", selector: "s2026", keyFingerprint: "F".repeat(43) };

describe("version 4 (DKIM email) signing and verification", () => {
  beforeEach(() => {
    stubServerKeys();
  });

  it("verifies and reports the DKIM domain, selector and key fingerprint", async () => {
    const { signDkimAttestation } = await import("@/lib/crypto/ed25519");
    const { verifyRecord } = await import("@/lib/crypto/verify");
    const { buildPublicKeysJson } = await import("@/lib/keys");
    const record = signDkimAttestation(HASH, DKIM, 1_765_000_000_000);
    expect(record.v).toBe(4);
    const result = verifyRecord(record, HASH, buildPublicKeysJson());
    expect(result).toEqual({
      ok: true,
      keyId: record.k,
      userSigned: false,
      dkim: { domain: "example.com", selector: "s2026", keyFingerprint: "F".repeat(43) },
    });
  });

  it("fails as bad-signature when the domain, selector, key or email is edited", async () => {
    const { signDkimAttestation } = await import("@/lib/crypto/ed25519");
    const { verifyRecord } = await import("@/lib/crypto/verify");
    const { buildPublicKeysJson } = await import("@/lib/keys");
    const keys = buildPublicKeysJson();
    const record = signDkimAttestation(HASH, DKIM, 1_765_000_000_000);
    for (const edit of [{ d: "evil.com" }, { ds: "other" }, { dk: "G".repeat(43) }, { e: "boss@example.com" }]) {
      expect(verifyRecord({ ...record, ...edit }, HASH, keys).reason).toBe("bad-signature");
    }
    expect(verifyRecord(record, "ef".repeat(32), keys).reason).toBe("hash-mismatch");
  });

  it("refuses to sign malformed DKIM details", async () => {
    const { signDkimAttestation } = await import("@/lib/crypto/ed25519");
    expect(() => signDkimAttestation(HASH, { ...DKIM, domain: "Example.com" })).toThrow();
    expect(() => signDkimAttestation(HASH, { ...DKIM, selector: "a~b" })).toThrow();
    expect(() => signDkimAttestation(HASH, { ...DKIM, keyFingerprint: "x" })).toThrow();
  });

  it("verifies a record built by hand from the documented layout, not by the app's encoder", async () => {
    const pair = stubServerKeys();
    const { decodeRecord } = await import("@/lib/record");
    const { verifyRecord } = await import("@/lib/crypto/verify");
    const { buildPublicKeysJson } = await import("@/lib/keys");
    const keyId = createHash("sha256").update(Buffer.from(pair.publicKeyBase64, "base64")).digest("base64url").slice(0, 16);
    const t = 1_765_000_000_000;
    const dk = "F".repeat(43);
    const s = pair.signHex(`contentproof-dkim/v1:${HASH}:jane@example.com:${t}:example.com:s2026:${dk}`);
    const h = Buffer.from(HASH, "hex").toString("base64url");
    const wire = `4~${keyId}~${h}~jane%40example.com~${t}~${s}~example.com~s2026~${dk}`;
    const record = decodeRecord(wire);
    if (!record) throw new Error("the hand-built payload did not decode");
    expect(verifyRecord(record, HASH, buildPublicKeysJson())).toMatchObject({ ok: true, dkim: { domain: "example.com" } });
  });
});
