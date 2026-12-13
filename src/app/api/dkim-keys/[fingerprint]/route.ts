import { jsonResponse, publicOptions, publicRoute } from "@/lib/public-route";
import { getDkimStore } from "@/lib/redis";

/**
 * GET /api/dkim-keys/[fingerprint]  →  a DKIM key a version 4 record was issued against.
 *
 * `fingerprint` is the record's `dk`: base64url SHA-256 of the key bytes.
 * Organisations rotate DKIM keys and remove old ones from DNS; this archive
 * keeps the key record as ContentProof saw it, so the original email can still
 * be checked later. Check the returned key hashes to the fingerprint.
 */
export const dynamic = "force-dynamic";

export const OPTIONS = publicOptions(["GET"]);

const FINGERPRINT_RE = /^[A-Za-z0-9_-]{43}$/;

export const GET = publicRoute(
  {
    limit: 60,
    prefix: "rl:dkim-keys",
    failureStatus: 503,
    failureMessage: "DKIM key archive unavailable",
    logTag: "[dkim-keys] archive unavailable",
    logLevel: "warn",
  },
  async (_request: Request, { params }: { params: Promise<{ fingerprint: string }> }): Promise<Response> => {
    const { fingerprint } = await params;
    if (!FINGERPRINT_RE.test(fingerprint)) return jsonResponse({ error: "Invalid key fingerprint" }, 400);
    const entry = await getDkimStore().getKey(fingerprint);
    if (!entry) return jsonResponse({ error: "Key not found" }, 404);
    return jsonResponse({ fingerprint, ...entry }, 200, { "Cache-Control": "public, max-age=86400" });
  }
);
