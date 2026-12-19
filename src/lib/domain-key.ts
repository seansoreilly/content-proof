import { fromBase64Url } from "@/lib/base64";
import { isRawPublicKey } from "@/lib/record";

/**
 * Domain-published account holder keys (ADR 0002). A business lists the
 * browser keys its people sign with as DNS TXT records:
 *
 *   _contentproof.<domain>  TXT  "v=CP1; k=ed25519; p=<base64url raw 32-byte key>"
 *
 * one record per key. A verifier holding a version 3 record takes the domain
 * of the record's email (covered by both signatures, so it cannot be swapped)
 * and checks whether that domain lists the record's account holder key. The
 * answer comes from DNS, not from ContentProof, so it is an independent
 * binding of key to domain.
 *
 * The check reports what the domain publishes now, not what it published when
 * the record was signed. Removing a record un-lists the key for old records
 * too; the record's timestamp and the transparency log carry the history.
 *
 * Environment-agnostic like the rest of the verifier: lookups go through an
 * injected resolver. `dohTxtResolver` uses DNS over HTTPS (fetch only); in
 * Node, wrap `dns.promises.resolveTxt` instead.
 */

export const DOMAIN_KEY_PREFIX = "_contentproof";
export const DOMAIN_KEY_VERSION = "CP1";

/** Sign-in is Google only, and nobody but Google can publish records for these. */
const CONSUMER_DOMAINS: ReadonlySet<string> = new Set(["gmail.com", "googlemail.com"]);

/** True for domains whose owners will never publish a ContentProof key for you (Google consumer mail). */
export function isConsumerDomain(domain: string): boolean {
  return CONSUMER_DOMAINS.has(domain.toLowerCase());
}

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const MAX_DOMAIN_LENGTH = 253 - DOMAIN_KEY_PREFIX.length - 1;

/** The lowercased domain of an address, or null when it is not a plain ASCII hostname with a dot. */
export function emailDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  const domain = email.slice(at + 1).toLowerCase();
  if (!domain || domain.length > MAX_DOMAIN_LENGTH) return null;
  const labels = domain.split(".");
  if (labels.length < 2 || !labels.every((label) => LABEL_RE.test(label))) return null;
  return domain;
}

/** The DNS name a domain's ContentProof key records live at. */
export function domainKeyName(domain: string): string {
  return `${DOMAIN_KEY_PREFIX}.${domain}`;
}

/** The TXT value that lists one account holder key. */
export function domainKeyTxtValue(publicKey: string): string {
  return `v=${DOMAIN_KEY_VERSION}; k=ed25519; p=${publicKey}`;
}

/**
 * The key a TXT string lists, or null when it is not a ContentProof key record.
 * `v=CP1` must be the first tag; `k=ed25519` and `p` are required; unknown
 * tags are ignored so later versions can add some; a repeated tag rejects the
 * record rather than guessing which one counts.
 */
export function parseDomainKeyTxt(txt: string): string | null {
  const tags = new Map<string, string>();
  const parts = txt.split(";").map((part) => part.trim()).filter(Boolean);
  for (const [i, part] of parts.entries()) {
    const eq = part.indexOf("=");
    if (eq <= 0) return null;
    const name = part.slice(0, eq).trim().toLowerCase();
    const value = part.slice(eq + 1).trim();
    if (tags.has(name)) return null;
    if (i === 0 && (name !== "v" || value !== DOMAIN_KEY_VERSION)) return null;
    tags.set(name, value);
  }
  if (tags.get("k")?.toLowerCase() !== "ed25519") return null;
  const key = tags.get("p");
  return isRawPublicKey(key) ? key : null;
}

/** The TXT strings at a name, and whether the resolver validated them with DNSSEC. */
export interface TxtLookup {
  /** One entry per TXT record, its character-strings already joined. Empty when there are none. */
  records: string[];
  authenticated: boolean;
}

/** Looks up TXT records. Resolves to no records for NXDOMAIN or NODATA; throws when the lookup fails. */
export type TxtResolver = (name: string) => Promise<TxtLookup>;

export type DomainKeyCheck =
  /** The domain lists the key. `dnssec` says whether the answer was DNSSEC-validated. */
  | { status: "listed"; domain: string; dnssec: boolean }
  /** The domain publishes ContentProof keys, but not this one. */
  | { status: "not-listed"; domain: string; dnssec: boolean }
  /** The domain publishes no ContentProof keys at all. */
  | { status: "no-record"; domain: string }
  /** The lookup failed; says nothing about the domain. */
  | { status: "unavailable"; domain: string }
  /** No lookup was made: a consumer address, an unusable domain, or no valid key. */
  | { status: "not-applicable"; domain: string | null };

function sameKey(a: string, b: string): boolean {
  const x = fromBase64Url(a);
  const y = fromBase64Url(b);
  return x.length === y.length && x.every((byte, i) => byte === y[i]);
}

/**
 * Whether the domain of `email` lists `publicKey`. Never throws: a failed
 * lookup is `unavailable`, which must not be shown as a negative answer.
 */
export async function checkDomainKey(
  email: string,
  publicKey: string | undefined,
  resolve: TxtResolver
): Promise<DomainKeyCheck> {
  const domain = emailDomain(email);
  if (!domain || CONSUMER_DOMAINS.has(domain) || !isRawPublicKey(publicKey)) {
    return { status: "not-applicable", domain };
  }
  let lookup: TxtLookup;
  try {
    lookup = await resolve(domainKeyName(domain));
  } catch {
    return { status: "unavailable", domain };
  }
  const keys = lookup.records.map(parseDomainKeyTxt).filter((key): key is string => key !== null);
  if (keys.length === 0) return { status: "no-record", domain };
  const listed = keys.some((key) => sameKey(key, publicKey));
  return { status: listed ? "listed" : "not-listed", domain, dnssec: lookup.authenticated };
}

/**
 * Join the character-strings of one TXT record as DoH JSON presents it
 * (`"part one" "part two"`), undoing `\"`, `\\` and `\DDD` escapes. Text that
 * is not quoted is returned as is.
 */
export function parseDohTxtData(data: string): string {
  if (!data.startsWith('"')) return data;
  let out = "";
  let inString = false;
  for (let i = 0; i < data.length; i++) {
    const c = data[i];
    if (!inString) {
      if (c === '"') inString = true;
      continue;
    }
    if (c === '"') {
      inString = false;
    } else if (c === "\\" && i + 1 < data.length) {
      const digits = data.slice(i + 1, i + 4);
      if (/^\d{3}$/.test(digits)) {
        out += String.fromCharCode(Number(digits));
        i += 3;
      } else {
        out += data[i + 1];
        i += 1;
      }
    } else {
      out += c;
    }
  }
  return out;
}

/** Public DoH JSON endpoint used by default. It must also appear in the CSP's connect-src. */
export const DEFAULT_DOH_ENDPOINT = "https://cloudflare-dns.com/dns-query";

const DNS_TYPE_TXT = 16;
const RCODE_NOERROR = 0;
const RCODE_NXDOMAIN = 3;

export interface DohTxtResolverOptions {
  endpoint?: string;
  fetch?: typeof fetch;
  /** Abort the lookup after this many milliseconds (default 5000). A network that silently drops DoH then reads as `unavailable` instead of hanging. */
  timeoutMs?: number;
}

const DEFAULT_DOH_TIMEOUT_MS = 5000;

/** A TXT resolver over DNS-over-HTTPS JSON (Cloudflare and Google dialect). */
export function dohTxtResolver(options: DohTxtResolverOptions = {}): TxtResolver {
  const endpoint = options.endpoint ?? DEFAULT_DOH_ENDPOINT;
  return async (name) => {
    const fetchImpl = options.fetch ?? fetch;
    const response = await fetchImpl(`${endpoint}?name=${encodeURIComponent(name)}&type=TXT`, {
      headers: { accept: "application/dns-json" },
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_DOH_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`DNS lookup failed: HTTP ${response.status}`);
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null) throw new Error("DNS lookup returned an unexpected body");
    const { Status, AD, Answer } = body as Record<string, unknown>;
    if (Status === RCODE_NXDOMAIN) return { records: [], authenticated: AD === true };
    if (Status !== RCODE_NOERROR) throw new Error(`DNS lookup failed: rcode ${String(Status)}`);
    if (Answer !== undefined && !Array.isArray(Answer)) throw new Error("DNS lookup returned an unexpected body");
    const records = (Answer ?? [])
      .filter(
        (rr): rr is { type: number; data: string } =>
          typeof rr === "object" && rr !== null && rr.type === DNS_TYPE_TXT && typeof rr.data === "string"
      )
      .map((rr) => parseDohTxtData(rr.data));
    return { records, authenticated: AD === true };
  };
}
