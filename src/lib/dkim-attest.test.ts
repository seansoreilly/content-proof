import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyDkimAttestation, MAX_ATTEST_EMAIL_BYTES } from "@/lib/dkim-attest";
import { buildMessage, fakeResolver, makeDkimKey, signatureHeader, signMessage } from "@/test/dkim-mail";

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
      expect(result.attestation.signatureIds).toEqual([expect.stringMatching(/^[0-9a-f]{64}$/)]);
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

  it("does not count the attest address in a display name or comment", async () => {
    // What an auto-reply to an attacker who chose their own display name looks like.
    for (const to of [`"${ATTEST}" <mallory@evil.example>`, `mallory@evil.example (${ATTEST})`]) {
      const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}`, to, cc: "" }), key);
      expect(await check(raw), to).toMatchObject({ ok: false, error: "not-addressed" });
    }
    const group = await signMessage(
      buildMessage({ subject: `contentproof-sign: ${HASH}`, to: `Records: ${ATTEST}, other@example.net;`, cc: "" }),
      key
    );
    expect(await check(group)).toMatchObject({ ok: true });
  });

  it("accepts a Subject folded across lines, as real mailers fold long ones", async () => {
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign:\r\n ${HASH}` }), key);
    expect(await check(raw)).toMatchObject({ ok: true, attestation: { hashHex: HASH } });
  });

  it("rejects a signature checked after its x= expiry", async () => {
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key, {
      expires: new Date(Date.now() + 60_000),
    });
    expect(await check(raw)).toMatchObject({ ok: true });
    const later = await verifyDkimAttestation(Buffer.from(raw), {
      attestAddress: ATTEST,
      resolver,
      now: new Date(Date.now() + 3_600_000),
    });
    expect(later).toMatchObject({ ok: false, error: "no-valid-signature" });
  });

  it("refuses a From address a record cannot carry, instead of failing to sign", async () => {
    const raw = await signMessage(
      buildMessage({ from: '"Jane" <"jane doe"@example.com>', subject: `contentproof-sign: ${HASH}` }),
      key
    );
    expect(await check(raw)).toMatchObject({ ok: false, error: "unsupported-address" });
  });

  it("reports every usable signature, unaffected by re-folding, so one email is one record", async () => {
    const second = { ...makeDkimKey("example.com", "s2027") };
    const both = fakeResolver([key, second]);
    const message = buildMessage({ subject: `contentproof-sign: ${HASH}` });
    const a = await signatureHeader(message, key);
    const b = await signatureHeader(message, second);
    const dual = await verifyDkimAttestation(Buffer.from(`${a}${b}${message}`), { attestAddress: ATTEST, resolver: both });
    const onlyB = await verifyDkimAttestation(Buffer.from(`${b}${message}`), { attestAddress: ATTEST, resolver: both });
    if (!dual.ok || !onlyB.ok) throw new Error("expected both to pass");
    expect(dual.attestation.signatureIds).toHaveLength(2);
    expect(dual.attestation.signatureIds).toContain(onlyB.attestation.signatureIds[0]);
    // Re-folding b= (extra whitespace inside the base64) is the same signature.
    const refolded = a.replace(/b=([A-Za-z0-9+/]{10})/, "b=$1\r\n\t ");
    expect(refolded).not.toBe(a);
    const again = await verifyDkimAttestation(Buffer.from(`${refolded}${message}`), { attestAddress: ATTEST, resolver: both });
    if (!again.ok) throw new Error(`expected a pass, got ${again.error}`);
    expect(again.attestation.signatureIds).toEqual([dual.attestation.signatureIds[0]]);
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

  it("rejects a signature from a subdomain or parent of the From domain (exact d= alignment)", async () => {
    const sub = makeDkimKey("em123.example.com", "s1");
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), sub);
    expect(await check(raw, { resolver: fakeResolver([sub]) })).toMatchObject({ ok: false, error: "not-aligned" });
    const parent = makeDkimKey("example.com", "s1");
    const fromSub = buildMessage({ from: "Jane <jane@mail.example.com>", subject: `contentproof-sign: ${HASH}` });
    const signedByParent = await signMessage(fromSub, parent);
    expect(await check(signedByParent, { resolver: fakeResolver([parent]) })).toMatchObject({
      ok: false,
      error: "not-aligned",
    });
  });

  it("refuses a non-ASCII From address, which could pass as a lookalike", async () => {
    const idn = makeDkimKey("xn--pple-43d.com", "s1");
    const raw = await signMessage(
      buildMessage({ from: "CEO <ceo@xn--pple-43d.com>", subject: `contentproof-sign: ${HASH}` }),
      idn
    );
    // The punycode (A-label) form is plain ASCII and accepted as written.
    expect(await check(raw, { resolver: fakeResolver([idn]) })).toMatchObject({ ok: true });
    const unicode = await signMessage(
      buildMessage({ from: "CEO <ceo@\u0430pple.com>", subject: `contentproof-sign: ${HASH}` }),
      idn
    );
    expect(await check(unicode, { resolver: fakeResolver([idn]) })).toMatchObject({ ok: false });
    const unicodeLocal = await signMessage(
      buildMessage({ from: "J <j\u00e4ne@example.com>", subject: `contentproof-sign: ${HASH}` }),
      key
    );
    expect(await check(unicodeLocal)).toMatchObject({ ok: false, error: "unsupported-address" });
  });

  it("refuses a hash other than the expected one, and a From address the allowlist rejects", async () => {
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key);
    const base = { attestAddress: ATTEST, resolver };
    expect(await verifyDkimAttestation(Buffer.from(raw), { ...base, expectedHashHex: "ab".repeat(32) })).toMatchObject({
      ok: false,
      error: "wrong-file",
    });
    expect(await verifyDkimAttestation(Buffer.from(raw), { ...base, expectedHashHex: HASH })).toMatchObject({ ok: true });
    expect(
      await verifyDkimAttestation(Buffer.from(raw), { ...base, isAllowedEmail: (e) => e.endsWith("@other.test") })
    ).toMatchObject({ ok: false, error: "domain-not-allowed" });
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
