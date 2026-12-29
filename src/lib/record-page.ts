import { isSignatureString } from "@/lib/record";
import { DEFAULT_SITE_ORIGIN } from "@/lib/site-origin";

/**
 * Absolute URL of the public record page, `/sig/<signature>`, on the same
 * origin the verification link uses. Null for anything that is not a
 * signature, so nothing else is ever put into a link.
 */
export function recordPageUrl(signature: string): string | null {
  if (!isSignatureString(signature)) return null;
  const base =
    process.env.NEXT_PUBLIC_VERIFY_BASE_URL?.trim() ||
    (typeof window !== "undefined" ? window.location.origin : DEFAULT_SITE_ORIGIN);
  return `${base.replace(/\/+$/, "")}/sig/${signature}`;
}

/**
 * An HTML link to a record page, for someone to paste into their own site. It
 * carries only the page address, which names no account.
 */
export function recordPageSnippet(url: string): string {
  const href = url.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<a href="${href}">Verify this file on ContentProof</a>`;
}
