import { beforeEach, describe, expect, it } from "vitest";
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
});
