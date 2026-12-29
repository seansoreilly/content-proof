"use client";

import { useEffect, useState, type ReactElement } from "react";
import { Button, Eyebrow } from "@/components/ui";
import { useCopiedFlag } from "@/components/useCopiedFlag";
import { track } from "@/lib/analytics";
import { recordPageSnippet, recordPageUrl } from "@/lib/record-page";

/**
 * Copy or share the address of a record's public page. Only for a record the
 * service stored, or the page will not exist.
 */
export function RecordPageShare({ signature }: { signature: string }): ReactElement | null {
  const { copied, flash } = useCopiedFlag<"page" | "snippet">();
  const [canShare, setCanShare] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const url = recordPageUrl(signature);

  useEffect(() => {
    setCanShare(typeof navigator.share === "function");
  }, []);

  if (!url) return null;

  const snippet = recordPageSnippet(url);

  const copy = async (target: "page" | "snippet"): Promise<void> => {
    setError(null);
    try {
      await navigator.clipboard.writeText(target === "page" ? url : snippet);
    } catch {
      setError("Could not copy. Select the text and copy it yourself.");
      return;
    }
    track("copy_record", { target: target === "page" ? "record_page" : "html_snippet" });
    flash(target);
  };

  const share = async (): Promise<void> => {
    setError(null);
    try {
      await navigator.share({ title: "ContentProof record", url });
    } catch (err) {
      // Closing the share sheet is a choice, not a failure.
      if (!(err instanceof Error && err.name === "AbortError")) {
        setError("Could not open sharing. Copy the link instead.");
      }
      return;
    }
    track("share_record", { target: "record_page" });
  };

  return (
    <section className="flex w-full flex-col gap-3" aria-label="Record page">
      <Eyebrow>Record page</Eyebrow>
      <p className="max-w-[60ch] text-sm text-mute">
        A web page for this record. It shows your email address to anyone with the link. ContentProof keeps the page
        for 365 days; the seal and verification link carry the record themselves and keep working after that.
      </p>
      <a className="break-all py-3 font-mono text-[13px] text-accent underline" href={url}>
        {url}
      </a>
      <div className="flex flex-wrap gap-3">
        <Button variant="secondary" onClick={() => void copy("page")}>
          {copied === "page" ? "Copied" : "Copy record page link"}
        </Button>
        {canShare && (
          <Button variant="secondary" onClick={() => void share()}>
            Share record page
          </Button>
        )}
      </div>
      <details>
        <summary className="eyebrow min-h-[44px] cursor-pointer select-none py-3">HTML link for your website</summary>
        <p className="max-w-[60ch] text-sm text-mute">
          The code holds no account details, but the page it opens shows your email address.
        </p>
        <code className="mt-3 block break-all font-mono text-[13px]">{snippet}</code>
        <Button variant="secondary" className="mt-3" onClick={() => void copy("snippet")}>
          {copied === "snippet" ? "Copied" : "Copy HTML"}
        </Button>
      </details>
      <span className="sr-only" role="status">
        {copied === "page" ? "Record page link copied" : copied === "snippet" ? "HTML link copied" : ""}
      </span>
      {error && (
        <p className="font-semibold text-void" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
