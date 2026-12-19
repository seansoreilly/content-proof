import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactElement } from "react";
import { AttestFlow } from "@/components/attest/AttestFlow";
import { Panel } from "@/components/ui";
import { getDkimAttestAddress, isDkimAttestEnabled } from "@/lib/dkim-config";

export const metadata: Metadata = { title: "Attest a file by email" };

export const dynamic = "force-dynamic";

export default function AttestPage(): ReactElement {
  if (!isDkimAttestEnabled()) notFound();
  return (
    <div className="mx-auto w-full max-w-[42rem] px-4 py-10 sm:py-16">
      <h1 className="mb-8">Attest a file by email</h1>
      <Panel>
        <AttestFlow attestAddress={getDkimAttestAddress()} />
      </Panel>
      <div className="mt-8 flex max-w-[60ch] flex-col gap-3 text-mute">
        <p>
          No ContentProof account is needed. Your organisation&apos;s mail system already signs the email you send
          (DKIM), with a key it publishes in its own DNS. ContentProof checks that signature and records that an email
          from your domain named this file.
        </p>
        <p>
          It proves that someone able to send email as your domain sent the file&apos;s fingerprint. It does not prove
          that your organisation approved the file. The file itself never leaves your browser; only the email you
          upload does.
        </p>
        <p data-testid="attest-public-notice">
          The From address of your email goes into the record and the public transparency log, permanently. Anyone who
          verifies the file will see it, and it cannot be removed later.
        </p>
      </div>
    </div>
  );
}
