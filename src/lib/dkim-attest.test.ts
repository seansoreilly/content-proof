import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyDkimAttestation, MAX_ATTEST_EMAIL_BYTES } from "@/lib/dkim-attest";
import { buildMessage, fakeResolver, makeDkimKey, signMessage } from "@/test/dkim-mail";

const ATTEST = "attest@contentproof.test";
const HASH = "0123456789abcdef".repeat(4);
const key = makeDkimKey();
const resolver = fakeResolver([key]);
const fingerprint = createHash("sha256").update(Buffer.from(key.publicKeyB64, "base64")).digest("base64url");

async function check(raw: string, opts: { resolver?: typeof resolver } = {}) {
  return verifyDkimAttestation(Buffer.from(raw), { attestAddress: ATTEST, resolver: opts.resolver ?? resolver });
}

describe("verifyDkimAttestation", () => {
  it("accepts an aligned, DKIM-signed email naming the hash and addressed to the attest address", async () => {
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key);
    const result = await check(raw);
    expect(result).toMatchObject({
      ok: true,
      attestation: {
        hashHex: HASH,
        email: "jane@example.com",
        domain: "example.com",
        selector: "s2026",
        keyFingerprint: fingerprint,
      },
    });
    if (result.ok) {
      expect(result.attestation.keyRecord).toContain(key.publicKeyB64);
      expect(result.attestation.signatureId).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it("accepts the marker in either case and the attest address in To", async () => {
    const raw = await signMessage(
      buildMessage({ subject: `ContentProof-Sign:  ${HASH.toUpperCase()}`, to: `ContentProof <${ATTEST.toUpperCase()}>`, cc: "" }),
      key
    );
    expect(await check(raw)).toMatchObject({ ok: true, attestation: { hashHex: HASH } });
  });

  it("rejects an unsigned email", async () => {
    expect(await check(buildMessage({ subject: `contentproof-sign: ${HASH}` }))).toMatchObject({ ok: false, error: "no-valid-signature" });
  });

  it("rejects an email edited after signing", async () => {
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key);
    const edited = raw.replace(HASH, "f".repeat(64));
    expect(await check(edited)).toMatchObject({ ok: false, error: "no-valid-signature" });
  });

  it("rejects a signature whose key cannot be found", async () => {
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key);
    expect(await check(raw, { resolver: fakeResolver([]) })).toMatchObject({ ok: false, error: "no-valid-signature" });
  });

  it("rejects a valid signature from a domain other than the From domain", async () => {
    const mailer = makeDkimKey("mailer.example.org", "m1");
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), mailer);
    expect(await check(raw, { resolver: fakeResolver([key, mailer]) })).toMatchObject({ ok: false, error: "not-aligned" });
  });

  it("rejects a signature that does not cover the subject or the recipients", async () => {
    const noSubject = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key, {
      headerList: ["from", "to", "cc", "date"],
    });
    expect(await check(noSubject)).toMatchObject({ ok: false, error: "headers-not-signed" });
    const noRecipients = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key, {
      headerList: ["from", "subject", "date"],
    });
    expect(await check(noRecipients)).toMatchObject({ ok: false, error: "headers-not-signed" });
  });

  it("requires the marker to be the whole subject, so replies that quote it do not count", async () => {
    for (const subject of [`Re: contentproof-sign: ${HASH}`, `Automatic reply: contentproof-sign: ${HASH}`, HASH, "hello"]) {
      const raw = await signMessage(buildMessage({ subject }), key);
      expect(await check(raw), subject).toMatchObject({ ok: false, error: "no-marker" });
    }
  });

  it("rejects an email not addressed to the attest address", async () => {
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}`, cc: "someone@example.net" }), key);
    expect(await check(raw)).toMatchObject({ ok: false, error: "not-addressed" });
    const lookalike = await signMessage(
      buildMessage({ subject: `contentproof-sign: ${HASH}`, cc: `x${ATTEST}` }),
      key
    );
    expect(await check(lookalike)).toMatchObject({ ok: false, error: "not-addressed" });
  });

  it("rejects automatic replies", async () => {
    const raw = await signMessage(
      buildMessage({ subject: `contentproof-sign: ${HASH}`, extraHeaders: ["Auto-Submitted: auto-replied"] }),
      key
    );
    expect(await check(raw)).toMatchObject({ ok: false, error: "auto-submitted" });
  });

  it("rejects an extra unsigned Subject or From added on top of a signed email", async () => {
    const raw = await signMessage(buildMessage({ subject: "hello" }), key);
    const injected = `Subject: contentproof-sign: ${HASH}\r\n${raw}`;
    expect(await check(injected)).toMatchObject({ ok: false, error: "duplicate-header" });
    const injectedFrom = `From: ceo@example.com\r\n${await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key)}`;
    expect(await check(injectedFrom)).toMatchObject({ ok: false, error: "duplicate-header" });
  });

  it("rejects a key marked as testing (t=y)", async () => {
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key);
    const testing = fakeResolver([], { [`s2026._domainkey.example.com`]: `v=DKIM1; t=y; k=rsa; p=${key.publicKeyB64}` });
    expect(await check(raw, { resolver: testing })).toMatchObject({ ok: false, error: "no-valid-signature" });
  });

  it("rejects body-length-limited (l=) and rsa-sha1 signatures", async () => {
    const limited = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key, { maxBodyLength: 5 });
    expect(await check(limited)).toMatchObject({ ok: false, error: "no-valid-signature" });
    const sha1 = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key, { algorithm: "rsa-sha1" });
    expect(await check(sha1)).toMatchObject({ ok: false, error: "no-valid-signature" });
  });

  it("rejects oversized and empty input before any DNS lookup", async () => {
    let lookups = 0;
    const counting = async (name: string, rrtype: string): Promise<string[][]> => {
      lookups += 1;
      return resolver(name, rrtype);
    };
    expect(await check("x".repeat(MAX_ATTEST_EMAIL_BYTES + 1), { resolver: counting })).toMatchObject({ ok: false, error: "too-large" });
    expect(await check("", { resolver: counting })).toMatchObject({ ok: false, error: "not-an-email" });
    expect(lookups).toBe(0);
  });
});
