import { Resolver } from "node:dns/promises";
import type { DnsTxtResolver } from "@/lib/dkim-attest";

/** The address an attesting email must be sent to (To or Cc). */
export const DEFAULT_DKIM_ATTEST_ADDRESS = "attest@contentproof.app";

export function getDkimAttestAddress(): string {
  return process.env.CONTENTPROOF_DKIM_ATTEST_ADDRESS?.trim().toLowerCase() || DEFAULT_DKIM_ATTEST_ADDRESS;
}

/**
 * Whether email attestation is switched on: `DKIM_ATTEST_ENABLED=true`. Off by
 * default, so the /attest page, its landing link and the API stay hidden until
 * the attest address can actually receive mail (an MX record and a mailbox).
 */
export function isDkimAttestEnabled(): boolean {
  return process.env.DKIM_ATTEST_ENABLED?.trim().toLowerCase() === "true";
}

/** One DNS attempt, 2 seconds. Up to five signatures each need a key lookup, so this bounds the route at ~10s. */
const DNS_TIMEOUT_MS = 2000;

/**
 * DNS for DKIM key lookups: the system's servers with a short timeout and no
 * retries, so a slow nameserver chosen by the email's sender cannot hold the
 * function open. A timeout reads as a failed lookup (no valid signature).
 * Tests mock this module.
 */
export function getDkimResolver(): DnsTxtResolver {
  const resolver = new Resolver({ timeout: DNS_TIMEOUT_MS, tries: 1 });
  return async (name, rrtype) => {
    if (rrtype !== "TXT") {
      const error = new Error(`DKIM lookups use TXT only, not ${rrtype}`) as Error & { code: string };
      error.code = "ENOTFOUND";
      throw error;
    }
    return resolver.resolveTxt(name);
  };
}
