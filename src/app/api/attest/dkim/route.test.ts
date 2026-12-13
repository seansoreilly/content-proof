import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { stubServerKeys } from "@/test/fixtures";
import { buildMessage, fakeResolver, makeDkimKey, signatureHeader, signMessage } from "@/test/dkim-mail";
import { verifyInclusionProof, type InclusionProofResponse } from "@/lib/log-verify";
import { parsePublicKeysJson } from "@/lib/keyset";
import { createMemoryStore } from "@/lib/rate-limit";
import { createMemoryLogStore } from "@/lib/log-store";
import { createMemoryRecordStore } from "@/lib/record-store";
import { createMemoryDkimStore } from "@/lib/dkim-store";
import { decodeRecord, encodeRecord, hashB64urlToHex, type SignatureRecord } from "@/lib/record";

const ATTEST = "attest@contentproof.test";
const HASH = "9f".repeat(32);
const key = makeDkimKey();
const secondKey = makeDkimKey("example.com", "s2027");
const resolver = fakeResolver([key, secondKey]);

let records = createMemoryRecordStore();
let log = createMemoryLogStore();
let dkim = createMemoryDkimStore();
let counters = createMemoryStore();

vi.mock("@/lib/redis", () => ({
  getCounterStore: () => counters,
  getRecordStore: () => records,
  getLogStore: () => log,
  getDkimStore: () => dkim,
}));
vi.mock("@/lib/dkim-config", () => ({
  getDkimAttestAddress: () => ATTEST,
  getDkimResolver: () => resolver,
}));

async function load() {
  vi.resetModules();
  return {
    attest: await import("@/app/api/attest/dkim/route"),
    keys: await import("@/app/api/dkim-keys/[fingerprint]/route"),
    proof: await import("@/app/api/log/proof/route"),
    wellKnown: await import("@/app/.well-known/public-keys.json/route"),
    verify: await import("@/lib/crypto/verify"),
    keyset: await import("@/lib/keys"),
  };
}

function post(body: string, ip = "203.0.113.7"): Request {
  return new Request("http://localhost/api/attest/dkim", {
    method: "POST",
    headers: { "content-type": "message/rfc822", "x-forwarded-for": ip },
    body,
  });
}

describe("POST /api/attest/dkim", () => {
  beforeEach(() => {
    stubServerKeys();
    records = createMemoryRecordStore();
    log = createMemoryLogStore();
    dkim = createMemoryDkimStore();
    counters = createMemoryStore();
  });

  it("issues a logged version 4 record that verifies against the file hash", async () => {
    const { attest, verify, keyset } = await load();
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key);
    const res = await attest.POST(post(raw));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { record: SignatureRecord; logIndex: number; logged: boolean; replay: boolean };
    expect(body).toMatchObject({ logIndex: 0, logged: true, replay: false });
    expect(body.record).toMatchObject({ v: 4, e: "jane@example.com", d: "example.com", ds: "s2026" });
    expect(hashB64urlToHex(body.record.h)).toBe(HASH);
    // Survives the QR round trip and verifies.
    const decoded = decodeRecord(encodeRecord(body.record));
    expect(decoded).toEqual(body.record);
    expect(verify.verifyRecord(body.record, HASH, keyset.buildPublicKeysJson())).toMatchObject({
      ok: true,
      dkim: { domain: "example.com", selector: "s2026" },
    });
    // Stored for lookup, never listed as the sender's account history.
    expect(await records.get(body.record.s)).toEqual(body.record);
    expect((await records.listByEmail("jane@example.com", { limit: 10 })).records).toEqual([]);
  });

  it("returns the first record unchanged when the same email is uploaded again", async () => {
    const { attest } = await load();
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key);
    const first = (await (await attest.POST(post(raw))).json()) as { record: SignatureRecord };
    const again = await attest.POST(post(raw));
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ record: first.record, logIndex: 0, logged: true, replay: true });
    expect(await log.size()).toBe(1);
  });

  it("treats a dual-signed email with one signature removed as the same email", async () => {
    const { attest } = await load();
    const message = buildMessage({ subject: `contentproof-sign: ${HASH}` });
    const a = await signatureHeader(message, key);
    const b = await signatureHeader(message, secondKey);
    const first = (await (await attest.POST(post(`${a}${b}${message}`))).json()) as { record: SignatureRecord };
    const onlyB = await attest.POST(post(`${b}${message}`));
    expect(await onlyB.json()).toMatchObject({ record: first.record, replay: true });
    expect(await log.size()).toBe(1);
  });

  it("logs a record whose first upload failed to reach the log when the email is uploaded again", async () => {
    const { attest } = await load();
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key);
    const realAppend = log.append.bind(log);
    log.append = async () => {
      throw new Error("log down");
    };
    const first = (await (await attest.POST(post(raw))).json()) as { record: SignatureRecord; logged: boolean };
    expect(first.logged).toBe(false);
    log.append = realAppend;
    expect(await (await attest.POST(post(raw))).json()).toMatchObject({ record: first.record, logIndex: 0, logged: true, replay: true });
  });

  it("puts the version 4 record in the transparency log with a verifiable inclusion proof", async () => {
    const { attest, proof, wellKnown } = await load();
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key);
    const { record } = (await (await attest.POST(post(raw))).json()) as { record: SignatureRecord };
    const keys = parsePublicKeysJson(await (await wellKnown.GET()).json());
    if (!keys) throw new Error("key set did not parse");
    const res = await proof.GET(new Request(`http://localhost/api/log/proof?signature=${record.s}`));
    expect(verifyInclusionProof(record, (await res.json()) as InclusionProofResponse, keys)).toBe(true);
  });

  it("archives the DKIM key and serves it by fingerprint", async () => {
    const { attest, keys } = await load();
    const raw = await signMessage(buildMessage({ subject: `contentproof-sign: ${HASH}` }), key);
    const { record } = (await (await attest.POST(post(raw))).json()) as { record: SignatureRecord };
    const expected = createHash("sha256").update(Buffer.from(key.publicKeyB64, "base64")).digest("base64url");
    expect(record.dk).toBe(expected);
    const ctx = (fingerprint: string) => ({ params: Promise.resolve({ fingerprint }) });
    const res = await keys.GET(new Request(`http://localhost/api/dkim-keys/${expected}`), ctx(expected));
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toMatchObject({ fingerprint: expected, domain: "example.com", selector: "s2026" });
    expect((await keys.GET(new Request("http://localhost/x"), ctx("A".repeat(43)))).status).toBe(404);
    expect((await keys.GET(new Request("http://localhost/x"), ctx("bad"))).status).toBe(400);
  });

  it("refuses an email that fails the checks with 422 and the reason, and logs nothing", async () => {
    const { attest } = await load();
    const raw = await signMessage(buildMessage({ subject: `Re: contentproof-sign: ${HASH}` }), key);
    const res = await attest.POST(post(raw));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "no-marker" });
    expect(await log.size()).toBe(0);
  });

  it("refuses an oversized body with 413", async () => {
    const { attest } = await load();
    expect((await attest.POST(post("x".repeat(300 * 1024)))).status).toBe(413);
  });

  it("rate limits per client IP", async () => {
    const { attest } = await load();
    for (let i = 0; i < 10; i++) expect((await attest.POST(post("not an email"))).status).toBe(422);
    expect((await attest.POST(post("not an email"))).status).toBe(429);
    expect((await attest.POST(post("not an email", "203.0.113.8"))).status).toBe(422);
  });
});
