"use client";

import { useState, type ChangeEvent, type ReactElement } from "react";
import { QrCodeGenerator } from "@/components/QrCodeGenerator";
import { Eyebrow } from "@/components/ui";
import { sha256Hash } from "@/lib/hash";
import { hashB64urlToHex, parseRecordObject, type SignatureRecord } from "@/lib/record";

export interface AttestFlowProps {
  /** The address the email must be sent to (To or Cc). */
  attestAddress: string;
}

type Issued = { record: SignatureRecord; logIndex: number | null; replay: boolean };

/** Read the attest route's answer: the record, or the reason it was refused. */
export function readAttestResponse(status: number, body: unknown): Issued | { error: string } {
  const o = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  if (status === 200) {
    const record = parseRecordObject(o.record);
    if (record) {
      return {
        record,
        logIndex: typeof o.logIndex === "number" ? o.logIndex : null,
        replay: o.replay === true,
      };
    }
  }
  if (status === 429) return { error: "Too many attempts. Wait a minute and try again." };
  return { error: typeof o.message === "string" ? o.message : "The email could not be checked. Try again later." };
}

/**
 * Three steps: hash the file here, send an email from the organisation's
 * domain with that hash as its subject, then upload the received email.
 */
export function AttestFlow({ attestAddress }: AttestFlowProps): ReactElement {
  const [hash, setHash] = useState<string | null>(null);
  const [hashing, setHashing] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);

  async function onFile(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    setIssued(null);
    setHashing(true);
    try {
      setHash(await sha256Hash(file));
    } catch {
      setError("The file could not be read.");
    } finally {
      setHashing(false);
    }
  }

  async function onEmail(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError(null);
    setIssued(null);
    setChecking(true);
    try {
      // With the selected file's hash, the server refuses an email naming a
      // different file before it issues and logs anything.
      const url = hash ? `/api/attest/dkim?hash=${hash}` : "/api/attest/dkim";
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "message/rfc822" },
        body: file,
      });
      const result = readAttestResponse(res.status, await res.json().catch(() => null));
      if ("error" in result) setError(result.error);
      else if (hash && hashB64urlToHex(result.record.h) !== hash) {
        setError("That email names a different file than the one selected above.");
      } else setIssued(result);
    } catch {
      setError("The email could not be sent for checking. Try again.");
    } finally {
      setChecking(false);
    }
  }

  const subject = hash ? `contentproof-sign: ${hash}` : null;

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <Eyebrow>1. Choose the file</Eyebrow>
        <input type="file" onChange={(e) => void onFile(e)} aria-label="File to attest" />
        {hashing && <p className="text-sm text-mute">Fingerprinting the file…</p>}
      </section>

      <section className="flex flex-col gap-3">
        <Eyebrow>2. Send an email from your organisation&apos;s address</Eyebrow>
        <dl className="grid gap-3">
          <div>
            <dt className="eyebrow">To or Cc</dt>
            <dd className="mt-1 break-all font-mono text-[13px]" data-testid="attest-address">
              {attestAddress}
            </dd>
          </div>
          <div>
            <dt className="eyebrow">Subject, exactly</dt>
            <dd className="mt-1 break-all font-mono text-[13px]" data-testid="attest-subject">
              {subject ?? "choose a file first"}
            </dd>
          </div>
        </dl>
        <p className="text-sm text-mute">
          Also send it to a mailbox you can open (yourself, at a different address), or Cc yourself. The copy in your
          Sent folder is usually not signed; the copy a recipient receives is.
        </p>
      </section>

      <section className="flex flex-col gap-3">
        <Eyebrow>3. Upload the received email</Eyebrow>
        <p className="text-sm text-mute">
          Open the received copy and save it whole: “Show original” then “Download original” in Gmail, “Save as” .eml
          in Outlook. Do not forward it.
        </p>
        <input
          type="file"
          accept=".eml,message/rfc822"
          onChange={(e) => void onEmail(e)}
          aria-label="Received email (.eml)"
          disabled={checking}
        />
        {checking && <p className="text-sm text-mute">Checking the email&apos;s DKIM signature…</p>}
      </section>

      {error && (
        <p className="font-medium text-void" role="alert">
          {error}
        </p>
      )}

      {issued && (
        <section className="flex flex-col gap-4" data-testid="attest-result">
          <Eyebrow>{issued.replay ? "Already attested" : "Attested"}</Eyebrow>
          <QrCodeGenerator record={issued.record} />
          <p className="text-sm text-mute" data-testid="attest-log">
            {issued.logIndex === null
              ? "Issued, but not yet in the transparency log."
              : `Transparency log entry #${issued.logIndex}.`}
          </p>
        </section>
      )}
    </div>
  );
}
