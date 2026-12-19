import { describe, expect, it } from "vitest";
import type { Redis } from "@upstash/redis";
import { createMemoryDkimStore, createRedisDkimStore, parseArchivedDkimKey } from "@/lib/dkim-store";
import type { SignatureRecord } from "@/lib/record";

const record: SignatureRecord = {
  v: 4,
  k: "AbCdEfGhIjKlMnOp",
  h: "q".repeat(42) + "s",
  e: "jane@example.com",
  t: 1,
  s: "S".repeat(86),
  d: "example.com",
  ds: "s1",
  dk: "K".repeat(43),
};

describe("DKIM store", () => {
  it("claims a DKIM signature once and returns the record that holds it", async () => {
    const store = createMemoryDkimStore();
    const first = { ...record, s: "A".repeat(86) };
    expect(await store.claimSignature("a".repeat(64), first)).toBeNull();
    expect(await store.claimSignature("a".repeat(64), { ...record, s: "B".repeat(86) })).toEqual(first);
  });

  it("stores claims in Redis with NX and refuses a corrupt claim", async () => {
    const data = new Map<string, unknown>();
    const redis = {
      set: async (key: string, value: unknown, opts?: { nx?: boolean }) => {
        if (opts?.nx && data.has(key)) return null;
        data.set(key, value);
        return "OK";
      },
      get: async (key: string) => data.get(key) ?? null,
    } as unknown as Redis;
    const store = createRedisDkimStore(redis);
    expect(await store.claimSignature("b".repeat(64), record)).toBeNull();
    expect(await store.claimSignature("b".repeat(64), { ...record, t: 2 })).toEqual(record);
    data.set(`dkimsig:${"c".repeat(64)}`, "{not json");
    await expect(store.claimSignature("c".repeat(64), record)).rejects.toThrow(/Corrupt/);
  });

  it("keeps the first sighting of a key", async () => {
    const store = createMemoryDkimStore();
    const entry = { domain: "example.com", selector: "s1", keyRecord: "v=DKIM1; p=AAAA", firstSeen: 1 };
    await store.archiveKey("fp", entry);
    await store.archiveKey("fp", { ...entry, firstSeen: 2 });
    expect(await store.getKey("fp")).toEqual(entry);
    expect(await store.getKey("missing")).toBeNull();
  });

  it("parses stored entries strictly", () => {
    expect(parseArchivedDkimKey('{"domain":"example.com","selector":"s","keyRecord":"p=A","firstSeen":3}')).toEqual({
      domain: "example.com",
      selector: "s",
      keyRecord: "p=A",
      firstSeen: 3,
    });
    expect(parseArchivedDkimKey("{bad")).toBeNull();
    expect(parseArchivedDkimKey({ domain: "x" })).toBeNull();
  });
});
