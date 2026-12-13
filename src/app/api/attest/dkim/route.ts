import { signDkimAttestation } from "@/lib/crypto/ed25519";
import { MAX_ATTEST_EMAIL_BYTES, verifyDkimAttestation } from "@/lib/dkim-attest";
import { getDkimAttestAddress, getDkimResolver } from "@/lib/dkim-config";
import { jsonResponse, publicOptions, publicRoute } from "@/lib/public-route";
import type { SignatureRecord } from "@/lib/record";
import { getDkimStore, getLogStore, getRecordStore } from "@/lib/redis";

/**
 * POST /api/attest/dkim  (body: the raw email, as saved from "Show original")
 *   → `{ record, logIndex, logged, replay }` with a version 4 record.
 *
 * No sign-in: the email's DKIM signature is the credential. The checks are in
 * src/lib/dkim-attest.ts; a refusal is 422 with `{ error, message }`.
 *
 * One email gives one record. The same email again returns the first record
 * unchanged (`replay: true`), so re-uploading cannot mint a later timestamp.
 * The DKIM key the email verified with is archived permanently and served at
 * /api/dkim-keys/<fingerprint>, so the email stays checkable after the
 * organisation rotates its key.
 */
export const dynamic = "force-dynamic";

/** The record's log index, appending it (and storing it) first if it is not in the log yet. Null on failure. */
async function logOnce(record: SignatureRecord): Promise<number | null> {
  try {
    const existing = await getLogStore().indexOf(record.s);
    if (existing !== null) return existing;
    await getRecordStore().put(record);
    return await getLogStore().append(record);
  } catch (storeError) {
    console.error("[attest/dkim] record NOT persisted / not in transparency log", storeError);
    return null;
  }
}

export const OPTIONS = publicOptions(["POST"]);

/** Read at most `max` bytes; null when the body is larger. */
async function readCappedBody(request: Request, max: number): Promise<Buffer | null> {
  const announced = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(announced) && announced > max) return null;
  if (!request.body) return Buffer.alloc(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

export const POST: (request: Request) => Promise<Response> = publicRoute(
  {
    limit: 10,
    prefix: "rl:attest-dkim",
    failureStatus: 500,
    failureMessage: "Internal Server Error",
    logTag: "[attest/dkim] failed",
  },
  async (request: Request): Promise<Response> => {
    const raw = await readCappedBody(request, MAX_ATTEST_EMAIL_BYTES);
    if (!raw) return jsonResponse({ error: "too-large", message: "The email is too large." }, 413);

    const checked = await verifyDkimAttestation(raw, {
      attestAddress: getDkimAttestAddress(),
      resolver: getDkimResolver(),
    });
    if (!checked.ok) return jsonResponse({ error: checked.error, message: checked.message }, 422);

    const { attestation } = checked;
    const now = Date.now();
    const record = signDkimAttestation(attestation.hashHex, attestation, now);

    const dkimStore = getDkimStore();
    // Fails closed: without the claims, one email could mint many records.
    // Every usable signature is claimed, so dropping one of them from the
    // email cannot make it look new.
    let earlier: SignatureRecord | null = null;
    try {
      for (const signatureId of attestation.signatureIds) {
        earlier = await dkimStore.claimSignature(signatureId, earlier ?? record);
        if (earlier) break;
      }
    } catch (error) {
      console.error("[attest/dkim] claim store unavailable", error);
      return jsonResponse({ error: "unavailable", message: "Attestation storage unavailable" }, 503);
    }
    if (earlier) {
      // The first upload may have claimed the email and then failed to log
      // the record; finish that now rather than leave it out of the log.
      const logIndex = await logOnce(earlier);
      return jsonResponse({ record: earlier, logIndex, logged: logIndex !== null, replay: true }, 200);
    }

    try {
      await dkimStore.archiveKey(attestation.keyFingerprint, {
        domain: attestation.domain,
        selector: attestation.selector,
        keyRecord: attestation.keyRecord,
        firstSeen: now,
      });
    } catch (archiveError) {
      console.error("[attest/dkim] DKIM key NOT archived", archiveError);
    }
    const logIndex = await logOnce(record);
    return jsonResponse({ record, logIndex, logged: logIndex !== null, replay: false }, 200);
  }
);
