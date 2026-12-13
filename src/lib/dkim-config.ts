import type { DnsTxtResolver } from "@/lib/dkim-attest";

/** The address an attesting email must be sent to (To or Cc). */
export const DEFAULT_DKIM_ATTEST_ADDRESS = "attest@contentproof.app";

export function getDkimAttestAddress(): string {
  return process.env.CONTENTPROOF_DKIM_ATTEST_ADDRESS?.trim().toLowerCase() || DEFAULT_DKIM_ATTEST_ADDRESS;
}

/** DNS for DKIM key lookups: undefined means mailauth's default (the system resolver). Tests mock this module. */
export function getDkimResolver(): DnsTxtResolver | undefined {
  return undefined;
}
