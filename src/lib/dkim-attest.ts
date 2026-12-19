import { createHash } from "node:crypto";
import { dkimVerify } from "mailauth";
import addressparser from "nodemailer/lib/addressparser";
import { isDkimDomain, isDkimSelector, isRecordEmail } from "@/lib/record";

/**
 * Check an email as an organisation's attestation of a file hash, by DKIM.
 * Server-only (mailauth and node:crypto); never import it from the verifier
 * or the browser. See documentation/adr/0003-dkim-email-attestation.md.
 *
 * The email counts only if all of these hold. The first four are read from
 * what the DKIM signature covers, so nobody can change them after sending:
 *  - a DKIM signature passes, its signing domain (d=) is exactly the From
 *    domain (not a parent or a subdomain: a mailing service's delegated
 *    subdomain, or a forgotten one taken over, must not vouch for every
 *    address on the domain), and it is not from a testing key, expired,
 *    rsa-sha1 or body-length limited (l=);
 *  - the From address is plain ASCII (an internationalised address could
 *    pass as a lookalike of a real one, e.g. a Cyrillic "а" in "apple");
 *  - the From address is allowed (the same ALLOWED_EMAIL_DOMAINS rule as
 *    sign-in, passed in by the route);
 *  - that signature covers From, Subject, and To or Cc;
 *  - the signed Subject is exactly `contentproof-sign: <sha-256 hex>`;
 *  - the signed To or Cc has the attest address as an actual recipient (an
 *    address in a display name or comment does not count);
 *  - one From and one Subject, at most one To and one Cc, and not an
 *    automatic reply (Auto-Submitted). These are read from the raw headers
 *    and only catch mistakes: an uploader can delete an unsigned header.
 *
 * The attest-address and exact-subject rules defeat the obvious forgery:
 * getting an organisation's auto-responder or helpdesk to echo an attacker's
 * hash back in a reply it DKIM-signs. Such a reply goes to the attacker, not
 * to the attest address, and its subject starts with "Re:" or similar.
 *
 * What a pass proves is limited, and the record says so: someone able to send
 * email as the domain (any employee, or any service the domain lets send as
 * it) sent this hash to ContentProof. Not that the organisation approved it.
 */

/** A hash-bearing email is a few kilobytes; attachments are neither needed nor wanted. */
export const MAX_ATTEST_EMAIL_BYTES = 256 * 1024;
const MAX_SIGNATURES = 5;
const SUBJECT_MARKER_RE = /^\s*contentproof-sign:\s*([0-9a-f]{64})\s*$/i;
const KEY_TAG_RE = /(?:^|;)\s*p=([^;]*)/i;

export type DnsTxtResolver = (name: string, rrtype: string) => Promise<string[][] | string[]>;

export interface DkimAttestation {
  /** The attested file hash, lowercase hex. */
  hashHex: string;
  /** The DKIM-signed From address, lowercase. */
  email: string;
  /** DKIM signing domain (`d=`), lowercase. */
  domain: string;
  /** DKIM selector (`s=`), lowercase. */
  selector: string;
  /** base64url SHA-256 of the DKIM public key bytes (`p=`). */
  keyFingerprint: string;
  /** The DKIM key record as looked up, kept so the email can be re-checked after the key rotates. */
  keyRecord: string;
  /**
   * Hex SHA-256 of each usable DKIM signature's `b=` bytes. All are claimed,
   * so removing one of two signatures cannot make the email look new.
   */
  signatureIds: string[];
}

export type DkimAttestError =
  | "too-large"
  | "not-an-email"
  | "auto-submitted"
  | "duplicate-header"
  | "no-valid-signature"
  | "not-aligned"
  | "unsupported-domain"
  | "unsupported-address"
  | "headers-not-signed"
  | "no-marker"
  | "not-addressed"
  | "wrong-file"
  | "domain-not-allowed";

export const DKIM_ATTEST_ERROR_MESSAGES: Record<DkimAttestError, string> = {
  "too-large": `The email is larger than ${MAX_ATTEST_EMAIL_BYTES / 1024} KB. Send the hash in the subject, without attachments.`,
  "not-an-email":
    "This is not an email message (.eml). Save the message with your mail client's “Show original” or “Download message”.",
  "auto-submitted": "This is an automatic reply, which cannot attest anything.",
  "duplicate-header": "The email has more than one From, Subject, To or Cc header.",
  "no-valid-signature":
    "No valid DKIM signature was found. Use the copy a recipient received (a Sent-folder copy is usually unsigned), and do not edit it.",
  "not-aligned":
    "The email is DKIM-signed, but not by exactly the domain in its From address (a parent domain or subdomain does not count).",
  "unsupported-domain": "The signing domain or selector is not in a form ContentProof can record.",
  "unsupported-address":
    "The From address is not in a form ContentProof can record. Internationalised (non-ASCII) addresses are not accepted.",
  "headers-not-signed": "The DKIM signature does not cover the From, Subject and To or Cc headers.",
  "no-marker": "The subject must be exactly “contentproof-sign: <file hash>”, with nothing before or after it.",
  "not-addressed": "The email was not sent to the ContentProof attest address (in To or Cc).",
  "wrong-file": "That email names a different file than the one you selected.",
  "domain-not-allowed": "ContentProof does not accept attestations from this email domain.",
};

export type DkimAttestResult =
  | { ok: true; attestation: DkimAttestation }
  | { ok: false; error: DkimAttestError; message: string };

export interface DkimAttestOptions {
  /** The address the email must be sent to, e.g. attest@contentproof.app. */
  attestAddress: string;
  /** DNS TXT resolver; defaults to the system resolver. Injected in tests. */
  resolver?: DnsTxtResolver;
  /** The time to check the signature's t= and x= against. */
  now?: Date;
  /** The hash the uploader expects (lowercase hex); a different signed hash is refused before anything is issued. */
  expectedHashHex?: string;
  /** Whether the From address may attest (the sign-in allowlist). Omitted means any address. */
  isAllowedEmail?: (email: string) => boolean;
}

function failure(error: DkimAttestError): DkimAttestResult {
  return { ok: false, error, message: DKIM_ATTEST_ERROR_MESSAGES[error] };
}

interface HeaderField {
  name: string;
  value: string;
}

/** Split a header block (or signed header lines) into unfolded fields. */
function parseHeaderFields(lines: string[]): HeaderField[] {
  const fields: HeaderField[] = [];
  for (const line of lines) {
    if (/^[ \t]/.test(line) && fields.length > 0) {
      fields[fields.length - 1].value += ` ${line.trim()}`;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    fields.push({ name: line.slice(0, colon).trim().toLowerCase(), value: line.slice(colon + 1).trim() });
  }
  return fields;
}

function messageHeaderFields(raw: string): HeaderField[] | null {
  const end = raw.search(/\r?\n\r?\n/);
  if (end <= 0) return null;
  return parseHeaderFields(raw.slice(0, end).split(/\r?\n/));
}

/** The actual recipient addresses of an address-list header, lowercase; names and comments are ignored. */
function addresses(value: string): string[] {
  return addressparser(value, { flatten: true }).map((mailbox) => mailbox.address.toLowerCase());
}

/** base64url SHA-256 of the key bytes in a DKIM key record's p= tag, or null. */
export function dkimKeyFingerprint(keyRecord: string): string | null {
  const base64 = keyRecord.match(KEY_TAG_RE)?.[1]?.replace(/\s+/g, "") ?? "";
  if (!base64) return null;
  const bytes = Buffer.from(base64, "base64");
  return bytes.length > 0 ? createHash("sha256").update(bytes).digest("base64url") : null;
}

/** Printable ASCII with exactly one @, and a domain ContentProof can record. */
function fromDomainOf(email: string): string | null {
  if (!/^[\x21-\x7e]+$/.test(email)) return null;
  const at = email.indexOf("@");
  if (at <= 0 || at !== email.lastIndexOf("@")) return null;
  const domain = email.slice(at + 1);
  return isDkimDomain(domain) ? domain : null;
}

type DkimResult = Awaited<ReturnType<typeof dkimVerify>>["results"][number];

function isUsable(result: DkimResult): boolean {
  return (
    result.status.result === "pass" &&
    Boolean(result.status.aligned) &&
    result.status.testing !== true &&
    result.signatureTimeValid !== false &&
    result.canonBodyLengthLimited !== true &&
    result.algo !== "rsa-sha1" &&
    typeof result.rr === "string" &&
    result.signingHeaders !== undefined
  );
}

export async function verifyDkimAttestation(raw: Buffer, options: DkimAttestOptions): Promise<DkimAttestResult> {
  if (raw.length > MAX_ATTEST_EMAIL_BYTES) return failure("too-large");
  const text = raw.toString("utf8");
  const fields = messageHeaderFields(text);
  if (!fields || !fields.some((field) => field.name === "from")) return failure("not-an-email");

  const count = (name: string): number => fields.filter((field) => field.name === name).length;
  const autoSubmitted = fields.filter((field) => field.name === "auto-submitted");
  if (autoSubmitted.some((field) => field.value.toLowerCase() !== "no")) return failure("auto-submitted");
  if (count("from") !== 1 || count("subject") !== 1 || count("to") > 1 || count("cc") > 1) {
    return failure("duplicate-header");
  }

  const verified = await dkimVerify(raw, {
    resolver: options.resolver,
    rejectRsaSha1: true,
    maxSignatures: MAX_SIGNATURES,
    ...(options.now ? { curTime: options.now } : {}),
  });
  if (verified.headerFrom.length !== 1) return failure("duplicate-header");

  const email = verified.headerFrom[0].toLowerCase();
  const fromDomain = fromDomainOf(email);
  if (!fromDomain || !isRecordEmail(email)) return failure("unsupported-address");

  const passing = verified.results.filter((result) => result.status.result === "pass");
  const exactlyAligned = (result: DkimResult): boolean => (result.signingDomain ?? "").toLowerCase() === fromDomain;
  const usable = passing.filter((result) => isUsable(result) && exactlyAligned(result));
  const chosen = usable[0];
  if (!chosen) {
    return failure(
      passing.some((result) => !result.status.aligned || !exactlyAligned(result)) ? "not-aligned" : "no-valid-signature"
    );
  }

  const domain = (chosen.signingDomain ?? "").toLowerCase();
  const selector = (chosen.selector ?? "").toLowerCase();
  const keyRecord = chosen.rr ?? "";
  const keyFingerprint = dkimKeyFingerprint(keyRecord);
  if (!isDkimDomain(domain) || !isDkimSelector(selector) || !keyFingerprint) return failure("unsupported-domain");

  const signedFields = parseHeaderFields((chosen.signingHeaders?.headers ?? []).flatMap((line) => line.split(/\r?\n/)));
  const signed = (name: string): HeaderField | undefined => signedFields.find((field) => field.name === name);
  const subject = signed("subject");
  const recipients = [signed("to"), signed("cc")].filter((field): field is HeaderField => field !== undefined);
  if (!signed("from") || !subject || recipients.length === 0) return failure("headers-not-signed");

  const marker = subject.value.match(SUBJECT_MARKER_RE);
  if (!marker) return failure("no-marker");

  const attestAddress = options.attestAddress.toLowerCase();
  if (!recipients.some((field) => addresses(field.value).includes(attestAddress))) return failure("not-addressed");

  const hashHex = marker[1].toLowerCase();
  if (options.expectedHashHex !== undefined && options.expectedHashHex.toLowerCase() !== hashHex) {
    return failure("wrong-file");
  }
  if (options.isAllowedEmail && !options.isAllowedEmail(email)) return failure("domain-not-allowed");

  // mailauth's id is SHA-256 of the decoded b= bytes, so re-folding the header cannot change it.
  const signatureIds = usable.map((result) =>
    /^[0-9a-f]{64}$/.test(result.id ?? "")
      ? (result.id as string)
      : createHash("sha256").update(Buffer.from((result.signature ?? "").replace(/\s+/g, ""), "base64")).digest("hex")
  );

  return {
    ok: true,
    attestation: {
      hashHex,
      email,
      domain,
      selector,
      keyFingerprint,
      keyRecord,
      signatureIds,
    },
  };
}
