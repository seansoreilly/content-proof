import { bytesToHex, fromBase64Url, hexToBytes, toBase64Url } from "@/lib/base64";

/**
 * The signature record is the complete, self-contained attestation that
 * travels inside the QR code / verification link. It is deliberately small so
 * the QR stays scannable, and every field is URL-safe so the record can live
 * in a URL fragment without further encoding.
 *
 * Wire format, version 2 (service attestation only):
 *   `2~<k>~<h>~<e>~<t>~<s>`
 *
 * Wire format, version 3 (account holder's own key plus service countersign):
 *   `3~<k>~<h>~<e>~<t>~<s>~<u>~<us>`
 *
 *  - k   service key id: first 16 chars of base64url(SHA-256(SPKI DER public key))
 *  - h   base64url SHA-256 of the file (43 chars)
 *  - e   signer email, percent-encoded (with `~` as %7E)
 *  - t   milliseconds since the Unix epoch
 *  - s   base64url Ed25519 signature by the service (86 chars)
 *  - u   base64url raw 32-byte Ed25519 public key held by the account holder (43 chars)
 *  - us  base64url Ed25519 signature by that key (86 chars)
 *
 * Messages that get signed (UTF-8):
 *  - the account holder's key signs        `<hash hex>:<email>:<t>`
 *  - the service signs, for version 2,     `<hash hex>:<email>:<t>`
 *  - the service signs, for version 3,     `<hash hex>:<email>:<t>:<u>:<us>`
 *    so the service attests to the user's key and signature as well.
 *
 * Wire format, version 4 (an email from the domain, checked by DKIM, then
 * attested by the service; see documentation/adr/0003-dkim-email-attestation.md):
 *   `4~<k>~<h>~<e>~<t>~<s>~<d>~<ds>~<dk>`
 *
 *  - e   the email's DKIM-signed From address (not a signed-in account)
 *  - d   the DKIM signing domain (`d=`), lowercase, aligned with the From domain
 *  - ds  the DKIM selector (`s=`), lowercase
 *  - dk  base64url SHA-256 of the DKIM public key bytes (`p=`) the email verified with (43 chars)
 *  - t   when the service checked the email, not the email's own Date
 *
 *  - the service signs, for version 4,
 *    `contentproof-dkim/v1:<hash hex>:<email>:<t>:<d>:<ds>:<dk>`
 *    whose prefix keeps it from ever matching a version 2 or 3 message.
 *
 * The version 2 layout predates this and must never change, or every existing
 * signature breaks.
 */
export const RECORD_VERSION = 2 as const;
export const RECORD_VERSION_USER_SIGNED = 3 as const;
export const RECORD_VERSION_DKIM = 4 as const;

export type RecordVersion = typeof RECORD_VERSION | typeof RECORD_VERSION_USER_SIGNED | typeof RECORD_VERSION_DKIM;

export interface SignatureRecord {
  v: RecordVersion;
  k: string;
  h: string;
  e: string;
  t: number;
  s: string;
  /** Present when v === 3. */
  u?: string;
  /** Present when v === 3. */
  us?: string;
  /** DKIM signing domain; present when v === 4. */
  d?: string;
  /** DKIM selector; present when v === 4. */
  ds?: string;
  /** base64url SHA-256 of the DKIM public key; present when v === 4. */
  dk?: string;
}

const SEPARATOR = "~";
const KEY_ID_RE = /^[A-Za-z0-9_-]{16}$/;
const B64_32_RE = /^[A-Za-z0-9_-]{43}$/;
const HASH_HEX_RE = /^[0-9a-f]{64}$/i;
const SIGNATURE_RE = /^[A-Za-z0-9_-]{86}$/;
// Plain decimal only: no sign, exponent, hex or leading zeros, so one record has one encoding.
const DECIMAL_RE = /^(?:0|[1-9]\d{0,15})$/;
// An address never contains whitespace or control characters; a line break
// inside a pasted link must not survive into the signed email field.
const CONTROL_OR_SPACE_RE = /[\s\u0000-\u001f\u007f]/;
// A lowercase DNS name with at least one dot (A-labels; underscores allowed as DKIM uses them).
const DKIM_DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
// A lowercase DKIM selector: one or more dot-separated labels.
const DKIM_SELECTOR_RE = /^(?=.{1,128}$)[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?(?:\.[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)*$/;

export const DKIM_SERVICE_MESSAGE_PREFIX = "contentproof-dkim/v1";

/** An address a record can carry: has an @, at most 320 characters, no spaces or control characters. */
export function isRecordEmail(value: unknown): value is string {
  return typeof value === "string" && value.includes("@") && value.length <= 320 && !CONTROL_OR_SPACE_RE.test(value);
}

export function isDkimDomain(value: unknown): value is string {
  return typeof value === "string" && DKIM_DOMAIN_RE.test(value);
}

export function isDkimSelector(value: unknown): value is string {
  return typeof value === "string" && DKIM_SELECTOR_RE.test(value);
}

export function buildSignedMessage(hashHex: string, email: string, timestamp: number): string {
  return `${hashHex}:${email}:${timestamp}`;
}

/** What the service signs for a version 3 record. */
export function buildServiceMessageV3(
  hashHex: string,
  email: string,
  timestamp: number,
  userPublicKey: string,
  userSignature: string
): string {
  return `${buildSignedMessage(hashHex, email, timestamp)}:${userPublicKey}:${userSignature}`;
}

/** What the service signs for a version 4 (DKIM email) record. */
export function buildServiceMessageDkim(
  hashHex: string,
  email: string,
  timestamp: number,
  domain: string,
  selector: string,
  keyFingerprint: string
): string {
  return `${DKIM_SERVICE_MESSAGE_PREFIX}:${hashHex}:${email}:${timestamp}:${domain}:${selector}:${keyFingerprint}`;
}

/** The message the service signed for a given record, whatever its version. */
export function serviceMessageFor(record: SignatureRecord, hashHex: string): string {
  if (record.v === RECORD_VERSION_DKIM) {
    return buildServiceMessageDkim(hashHex, record.e, record.t, record.d ?? "", record.ds ?? "", record.dk ?? "");
  }
  if (record.v === RECORD_VERSION_USER_SIGNED && record.u && record.us) {
    return buildServiceMessageV3(hashHex, record.e, record.t, record.u, record.us);
  }
  return buildSignedMessage(hashHex, record.e, record.t);
}

export function hashHexToB64url(hashHex: string): string {
  if (!HASH_HEX_RE.test(hashHex)) throw new Error("Invalid SHA-256 hex digest");
  return toBase64Url(hexToBytes(hashHex.toLowerCase()));
}

export function hashB64urlToHex(hashB64url: string): string {
  if (!B64_32_RE.test(hashB64url)) throw new Error("Invalid SHA-256 base64url digest");
  const bytes = fromBase64Url(hashB64url);
  if (bytes.length !== 32) throw new Error("Invalid SHA-256 digest length");
  return bytesToHex(bytes);
}

/** True when the string is a well-formed base64url raw Ed25519 public key. */
export function isRawPublicKey(value: unknown): value is string {
  if (typeof value !== "string" || !B64_32_RE.test(value)) return false;
  try {
    return fromBase64Url(value).length === 32;
  } catch {
    return false;
  }
}

/**
 * True for a SHA-256 digest written as 64 hex characters, in either case.
 * Clients may send uppercase hex; callers lowercase before signing.
 */
export function isHashHex(value: unknown): value is string {
  return typeof value === "string" && HASH_HEX_RE.test(value);
}

/** True for a well-formed base64url Ed25519 signature (64 bytes, 86 characters). */
export function isSignatureString(value: unknown): value is string {
  return typeof value === "string" && SIGNATURE_RE.test(value);
}

function encodeEmail(email: string): string {
  return encodeURIComponent(email).replace(/~/g, "%7E");
}

export function encodeRecord(record: SignatureRecord): string {
  const fields = [
    String(record.v),
    record.k,
    record.h,
    encodeEmail(record.e),
    String(record.t),
    record.s,
  ];
  if (record.v === RECORD_VERSION_USER_SIGNED) fields.push(record.u ?? "", record.us ?? "");
  if (record.v === RECORD_VERSION_DKIM) fields.push(record.d ?? "", record.ds ?? "", record.dk ?? "");
  return fields.join(SEPARATOR);
}

/**
 * Validate an untyped object (e.g. a parsed JSON body) as a signature record.
 * Strict about types: `v` and `t` must already be numbers, with no string
 * coercion. The wire decoder converts its string fields before calling this.
 */
export function parseRecordObject(input: unknown): SignatureRecord | null {
  if (!input || typeof input !== "object") return null;
  const o = input as Record<string, unknown>;
  const v: RecordVersion | null =
    o.v === RECORD_VERSION
      ? RECORD_VERSION
      : o.v === RECORD_VERSION_USER_SIGNED
        ? RECORD_VERSION_USER_SIGNED
        : o.v === RECORD_VERSION_DKIM
          ? RECORD_VERSION_DKIM
          : null;
  const t = o.t;
  if (
    v === null ||
    typeof o.k !== "string" || !KEY_ID_RE.test(o.k) ||
    typeof o.h !== "string" || !B64_32_RE.test(o.h) ||
    !isRecordEmail(o.e) ||
    typeof t !== "number" || !Number.isSafeInteger(t) || t <= 0 ||
    !isSignatureString(o.s)
  ) {
    return null;
  }
  const hasDkimFields = o.d !== undefined || o.ds !== undefined || o.dk !== undefined;
  if (v === RECORD_VERSION_DKIM) {
    if (o.u !== undefined || o.us !== undefined) return null;
    if (!isDkimDomain(o.d) || !isDkimSelector(o.ds) || typeof o.dk !== "string" || !B64_32_RE.test(o.dk)) return null;
    return { v, k: o.k, h: o.h, e: o.e, t, s: o.s, d: o.d, ds: o.ds, dk: o.dk };
  }
  if (hasDkimFields) return null;
  if (v === RECORD_VERSION_USER_SIGNED) {
    if (!isRawPublicKey(o.u) || !isSignatureString(o.us)) return null;
    return { v, k: o.k, h: o.h, e: o.e, t, s: o.s, u: o.u, us: o.us };
  }
  if (o.u !== undefined || o.us !== undefined) return null;
  return { v, k: o.k, h: o.h, e: o.e, t, s: o.s };
}

/** Decode the compact wire format. Returns null for anything malformed. */
export function decodeRecord(payload: string): SignatureRecord | null {
  if (typeof payload !== "string" || payload.length === 0) return null;
  const parts = payload.trim().split(SEPARATOR);
  if (parts.length !== 6 && parts.length !== 8 && parts.length !== 9) return null;
  const [v, k, h, encodedEmail, t, s, u, us] = parts;
  if ((parts.length === 8) !== (v === String(RECORD_VERSION_USER_SIGNED))) return null;
  if ((parts.length === 9) !== (v === String(RECORD_VERSION_DKIM))) return null;
  let e: string;
  try {
    e = decodeURIComponent(encodedEmail);
  } catch {
    return null;
  }
  // The wire format carries numbers as decimal strings; convert them here so
  // parseRecordObject can stay strict about JSON types.
  if (!DECIMAL_RE.test(v) || !DECIMAL_RE.test(t)) return null;
  const vNum = Number(v);
  const tNum = Number(t);
  if (parts.length === 9) {
    const [, , , , , , d, ds, dk] = parts;
    return parseRecordObject({ v: vNum, k, h, e, t: tNum, s, d, ds, dk });
  }
  return parseRecordObject(
    parts.length === 8
      ? { v: vNum, k, h, e, t: tNum, s, u, us }
      : { v: vNum, k, h, e, t: tNum, s }
  );
}

const FRAGMENT_PARAM = "P";

/**
 * Build the link embedded in the QR code. The record rides in the URL fragment
 * so browsers never send it to the server: verification stays client-side and
 * the payload never lands in request logs.
 */
export function createVerificationUrl(encodedRecord: string, baseUrl?: string): string {
  // An empty or blank NEXT_PUBLIC_VERIFY_BASE_URL (as .env.example ships it)
  // counts as unset, so QR codes never carry a relative link.
  const base =
    baseUrl ??
    (process.env.NEXT_PUBLIC_VERIFY_BASE_URL?.trim() ||
      (typeof window !== "undefined" ? window.location.origin : ""));
  return `${base.replace(/\/$/, "")}/verify#${FRAGMENT_PARAM}=${encodedRecord}`;
}

/**
 * Pull the raw (still percent-encoded) payload out of a verification URL or a
 * bare `#P=...` fragment. Deliberately avoids URLSearchParams, which would
 * decode %7E back into the separator character.
 */
export function extractPayloadFromUrl(urlOrFragment: string): string | null {
  const hashIndex = urlOrFragment.indexOf("#");
  const fragment = hashIndex >= 0 ? urlOrFragment.slice(hashIndex + 1) : urlOrFragment;
  for (const segment of fragment.split("&")) {
    if (segment.startsWith(`${FRAGMENT_PARAM}=`)) {
      const value = segment.slice(FRAGMENT_PARAM.length + 1);
      return value.length > 0 ? value : null;
    }
  }
  return null;
}
