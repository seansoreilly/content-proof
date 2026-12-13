import type { Redis } from "@upstash/redis";
import { parseRecordObject, type SignatureRecord } from "@/lib/record";

/**
 * What the DKIM email route remembers, permanently (no TTL):
 *  - which email (by DKIM signature) produced which record, so replaying the
 *    same email returns the same record instead of minting a later one;
 *  - every DKIM key a record was issued against, by fingerprint, so anyone
 *    holding the email can re-check its DKIM signature after the
 *    organisation rotates or removes the key from DNS.
 */
export interface ArchivedDkimKey {
  domain: string;
  selector: string;
  /** The DKIM key record exactly as looked up, e.g. `v=DKIM1; k=rsa; p=…`. */
  keyRecord: string;
  /** Milliseconds since the epoch when ContentProof first saw it. */
  firstSeen: number;
}

export interface DkimStore {
  /**
   * Claim a DKIM signature for a record. Returns null when this call claimed
   * it, or the record that already holds it (kept whole and permanently, so a
   * replay gets the identical record back even after the record store's TTL).
   */
  claimSignature(signatureId: string, record: SignatureRecord): Promise<SignatureRecord | null>;
  /** Keep the first sighting of a key; later sightings change nothing. */
  archiveKey(fingerprint: string, entry: ArchivedDkimKey): Promise<void>;
  getKey(fingerprint: string): Promise<ArchivedDkimKey | null>;
}

const SIGNATURE_PREFIX = "dkimsig:";
const KEY_PREFIX = "dkimkey:";

export function parseArchivedDkimKey(raw: unknown): ArchivedDkimKey | null {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null) return null;
  const { domain, selector, keyRecord, firstSeen } = value as Record<string, unknown>;
  if (typeof domain !== "string" || typeof selector !== "string" || typeof keyRecord !== "string") return null;
  if (typeof firstSeen !== "number" || !Number.isFinite(firstSeen)) return null;
  return { domain, selector, keyRecord, firstSeen };
}

/** The record a claim holds. A claim that cannot be read is an error, never "unclaimed". */
function parseClaim(raw: unknown): SignatureRecord {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      value = null;
    }
  }
  const record = parseRecordObject(value);
  if (!record) throw new Error("Corrupt DKIM signature claim");
  return record;
}

export function createMemoryDkimStore(): DkimStore {
  const signatures = new Map<string, SignatureRecord>();
  const keys = new Map<string, ArchivedDkimKey>();
  return {
    async claimSignature(signatureId, record) {
      const existing = signatures.get(signatureId);
      if (existing !== undefined) return { ...existing };
      signatures.set(signatureId, { ...record });
      return null;
    },
    async archiveKey(fingerprint, entry) {
      if (!keys.has(fingerprint)) keys.set(fingerprint, { ...entry });
    },
    async getKey(fingerprint) {
      const entry = keys.get(fingerprint);
      return entry ? { ...entry } : null;
    },
  };
}

export function createRedisDkimStore(redis: Redis): DkimStore {
  return {
    async claimSignature(signatureId, record) {
      const key = `${SIGNATURE_PREFIX}${signatureId}`;
      const set = await redis.set(key, JSON.stringify(record), { nx: true });
      if (set !== null) return null;
      return parseClaim(await redis.get<unknown>(key));
    },
    async archiveKey(fingerprint, entry) {
      await redis.set(`${KEY_PREFIX}${fingerprint}`, JSON.stringify(entry), { nx: true });
    },
    async getKey(fingerprint) {
      return parseArchivedDkimKey(await redis.get<unknown>(`${KEY_PREFIX}${fingerprint}`));
    },
  };
}
