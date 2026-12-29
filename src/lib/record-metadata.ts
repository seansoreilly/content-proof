import type { Metadata } from "next";

const TITLE = "Record";

/**
 * Says what any record proves, whichever version it is (a signed-in account or,
 * for an emailed attestation, a From address), and what it does not.
 */
const DESCRIPTION =
  "A ContentProof record that a file's SHA-256 hash was submitted under a named email address at a stated time. It does not prove who wrote or owns the file.";

/**
 * Title and link preview for a public record page. Fixed text: it takes no
 * record, so no email address, hash or key can reach a preview.
 */
export function recordPageMetadata(): Metadata {
  const title = `${TITLE} – ContentProof`;
  return {
    title: TITLE,
    description: DESCRIPTION,
    // Record pages show an email address: anyone with the link may read one,
    // but search engines should not list them.
    robots: { index: false },
    // A page's openGraph replaces the layout's whole object, whose url and
    // title are the home page's, so each field is set here.
    openGraph: { title, description: DESCRIPTION, siteName: "ContentProof", type: "website" },
    twitter: { card: "summary", title, description: DESCRIPTION },
  };
}
