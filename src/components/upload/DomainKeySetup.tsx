"use client";

import React, { useState } from "react";
import { Button, Eyebrow } from "@/components/ui";
import {
  checkDomainKey,
  dohTxtResolver,
  domainKeyName,
  domainKeyTxtValue,
  emailDomain,
  isConsumerDomain,
  type DomainKeyCheck,
  type TxtResolver,
} from "@/lib/domain-key";

export interface DomainKeySetupProps {
  email: string;
  publicKey: string;
  /** For tests; defaults to DNS over HTTPS. */
  resolver?: TxtResolver;
}

function checkText(check: DomainKeyCheck): string {
  switch (check.status) {
    case "listed":
      return `Listed. Verifiers will see that ${check.domain} vouches for this key${
        check.dnssec ? " (DNSSEC-validated by the resolver)" : ""
      }.`;
    case "not-listed":
      return `${check.domain} lists other ContentProof keys, but not this one yet. DNS changes can take a while to appear.`;
    case "no-record":
      return `No ContentProof record at ${domainKeyName(check.domain)} yet. DNS changes can take a while to appear.`;
    case "unavailable":
      return "Could not reach DNS. Try again in a moment.";
    case "not-applicable":
      return "This address cannot be checked.";
  }
}

/**
 * Shows the DNS TXT record that lets the signed-in account's domain vouch for
 * this browser's signing key (ADR 0002), and checks whether it is live.
 */
export function DomainKeySetup({ email, publicKey, resolver }: DomainKeySetupProps): React.JSX.Element | null {
  const [check, setCheck] = useState<DomainKeyCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const domain = emailDomain(email);
  if (!domain) return null;

  if (isConsumerDomain(domain)) {
    return (
      <p className="text-sm text-mute" data-testid="domain-key-setup">
        Sign in with a Google Workspace account on your organisation&apos;s domain to have that domain vouch for
        your signing key in DNS.
      </p>
    );
  }

  async function runCheck(): Promise<void> {
    setChecking(true);
    try {
      setCheck(await checkDomainKey(email, publicKey, resolver ?? dohTxtResolver()));
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="space-y-2 pt-2" data-testid="domain-key-setup">
      <Eyebrow>Have {domain} vouch for this key</Eyebrow>
      <p className="text-sm text-mute">
        Ask whoever manages DNS for {domain} to add this TXT record. One record per key: add another for each
        browser your team signs from. Verifiers then see that the domain lists the key, checked against public DNS
        rather than ContentProof.
      </p>
      <dl className="space-y-1 text-sm">
        <dt className="text-mute">Name</dt>
        <dd>
          <code className="block break-all font-mono text-[13px]">{domainKeyName(domain)}</code>
        </dd>
        <dt className="text-mute">Type</dt>
        <dd>
          <code className="font-mono text-[13px]">TXT</code>
        </dd>
        <dt className="text-mute">Value</dt>
        <dd>
          <code className="block break-all font-mono text-[13px]">{domainKeyTxtValue(publicKey)}</code>
        </dd>
      </dl>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" onClick={() => void runCheck()} disabled={checking}>
          {checking ? "Checking…" : "Check DNS"}
        </Button>
        {check && (
          <p className="text-sm" role="status" data-testid="domain-key-check">
            {checkText(check)}
          </p>
        )}
      </div>
    </div>
  );
}
