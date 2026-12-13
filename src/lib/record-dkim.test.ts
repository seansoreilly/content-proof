import { describe, expect, it } from "vitest";
import {
  RECORD_VERSION_DKIM,
  buildServiceMessageDkim,
  decodeRecord,
  encodeRecord,
  parseRecordObject,
  serviceMessageFor,
  type SignatureRecord,
} from "@/lib/record";

const HASH_HEX = "ab".repeat(32);
const dkimRecord: SignatureRecord = {
  v: RECORD_VERSION_DKIM,
  k: "AbCdEfGhIjKlMnOp",
  h: "q".repeat(42) + "s",
  e: "jane@example.com",
  t: 1_765_000_000_000,
  s: "S".repeat(86),
  d: "example.com",
  ds: "google._2026",
  dk: "K".repeat(43),
};

describe("version 4 (DKIM email) records", () => {
  it("round-trips through the compact payload", () => {
    const payload = encodeRecord(dkimRecord);
    expect(payload.startsWith("4~")).toBe(true);
    expect(payload.split("~")).toHaveLength(9);
    expect(decodeRecord(payload)).toEqual(dkimRecord);
  });

  it("signs a domain-separated message that cannot collide with versions 2 and 3", () => {
    const message = buildServiceMessageDkim(HASH_HEX, "jane@example.com", 1, "example.com", "sel", "K".repeat(43));
    expect(message).toBe(`contentproof-dkim/v1:${HASH_HEX}:jane@example.com:1:example.com:sel:${"K".repeat(43)}`);
    // Version 2 and 3 messages start with 64 hex characters; this one never does.
    expect(/^[0-9a-f]{64}:/.test(message)).toBe(false);
    expect(serviceMessageFor(dkimRecord, HASH_HEX)).toBe(
      buildServiceMessageDkim(HASH_HEX, dkimRecord.e, dkimRecord.t, "example.com", "google._2026", "K".repeat(43))
    );
  });

  it("rejects version 4 records with missing, malformed or extra fields", () => {
    expect(parseRecordObject({ ...dkimRecord, d: undefined })).toBeNull();
    expect(parseRecordObject({ ...dkimRecord, d: "Example.COM" })).toBeNull(); // lowercase only
    expect(parseRecordObject({ ...dkimRecord, d: "localhost" })).toBeNull(); // needs a dot
    expect(parseRecordObject({ ...dkimRecord, d: "exa mple.com" })).toBeNull();
    expect(parseRecordObject({ ...dkimRecord, ds: "" })).toBeNull();
    expect(parseRecordObject({ ...dkimRecord, ds: "bad~sel" })).toBeNull();
    expect(parseRecordObject({ ...dkimRecord, dk: "short" })).toBeNull();
    expect(parseRecordObject({ ...dkimRecord, u: "A".repeat(43) })).toBeNull();
    // Earlier versions may not carry DKIM fields.
    expect(parseRecordObject({ ...dkimRecord, v: 2 })).toBeNull();
    expect(decodeRecord(encodeRecord(dkimRecord).split("~").slice(0, 8).join("~"))).toBeNull();
  });

  it("still decodes versions 2 and 3 exactly as before", () => {
    const v2 = { v: 2 as const, k: dkimRecord.k, h: dkimRecord.h, e: dkimRecord.e, t: dkimRecord.t, s: dkimRecord.s };
    expect(decodeRecord(encodeRecord(v2))).toEqual(v2);
    const v3 = { ...v2, v: 3 as const, u: "U".repeat(43), us: "W".repeat(86) };
    expect(decodeRecord(encodeRecord(v3))).toEqual(v3);
  });
});
