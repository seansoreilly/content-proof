# ADR 0003: Attesting a file by a DKIM-signed email

Status: Proposed on 2026-12-13, as a proof of concept on a draft PR.

## Context

Every record so far names a Google account. That suits a person, not an
organisation: a company cannot sign "as acme.example" through ContentProof,
because the identity is whoever is signed in, and a Google account is not a
corporate identity.

Organisations already publish signing keys in their own DNS: DKIM. Every
mainstream mail system signs outgoing mail with a key at
`<selector>._domainkey.<domain>`, and DMARC makes that signature the basis
for trusting the From domain. The DKIM key cannot sign anything other than
email, and reusing it would need the organisation's private key, which it
will not hand over. But an email it signs can carry a statement. If the
signed Subject is a file hash, the DKIM signature is the organisation's mail
system vouching that the hash came from its domain.

ADR 0002 (PR #17) considered a ContentProof-specific key published in DNS.
That needs each organisation to adopt a new record; DKIM needs nothing new.

## Decision

Add record version 4, issued by `POST /api/attest/dkim` from an uploaded
`.eml`, with no sign-in:

```
4~<kid>~<hash>~<email>~<timestamp>~<signature>~<d>~<ds>~<dk>
```

- `email` is the email's DKIM-signed From address; `d` and `ds` are the DKIM
  domain and selector; `dk` is base64url SHA-256 of the DKIM key bytes.
- `timestamp` is when ContentProof checked the email, not the email's Date.
- The service signs `contentproof-dkim/v1:<hash>:<email>:<t>:<d>:<ds>:<dk>`.
  The prefix keeps it from ever equalling a version 2 or 3 statement.

`src/lib/dkim-attest.ts` accepts an email only when every one of these holds,
each read from what the DKIM signature covers:

1. A DKIM signature passes and is aligned with the From domain (a mailing
   service's own signature vouches for the service, not its customers). Not
   from a testing key (`t=y`), not expired, not rsa-sha1, not limited by `l=`.
2. That signature covers From, Subject, and To or Cc.
3. The signed Subject is exactly `contentproof-sign: <sha-256 hex>`.
4. The signed To or Cc contains the attest address
   (`CONTENTPROOF_DKIM_ATTEST_ADDRESS`, default `attest@contentproof.app`).
5. One From and one Subject, and not an automatic reply (`Auto-Submitted`).

Rules 3 and 4 defeat the obvious forgery: getting an organisation's
auto-responder or helpdesk to echo an attacker's hash back in a reply that
the organisation DKIM-signs. Such a reply is addressed to the attacker and
its Subject starts "Re:" or similar.

One email gives one record: the DKIM signature is claimed in Redis (`NX`),
and uploading the same email again returns the first record unchanged. The
DKIM key record is archived permanently by fingerprint and served at
`/api/dkim-keys/<dk>`, because organisations rotate DKIM keys and remove old
ones from DNS. Version 4 records are not indexed by email: the address is not
a signed-in account, and the record must not appear in anyone's account
history.

## What a version 4 record proves

That someone able to send email as the domain (any employee with a mailbox,
or any service the domain authorises to send as it) sent this hash to
ContentProof, and that the domain's mail system signed it. Not that the
organisation approved the file. The verify page says both.

ContentProof's own signature and transparency log still carry the weight of
"when": the DKIM signature's own `t=` is optional and set by the sender.

## Consequences

- No new adoption step for organisations: any domain with DKIM and DMARC can
  attest today.
- The uploader needs the received copy of the email. A Sent-folder copy is
  usually unsigned (the signature is added on the way out), so the uploader
  Ccs a mailbox they can open and downloads it whole ("Show original").
- Mail sent to the attest address bounces until inbound mail is configured
  for it (an MX record and a mailbox or inbound-mail provider). The upload
  route does not need the mail to arrive, but bounces are noise for the
  sender. Receiving the mail directly, instead of an upload, is a possible
  next step.
- Anyone who has the email can check it independently of ContentProof,
  using the archived key; anyone who has only the record trusts ContentProof
  to have checked it, as with versions 2 and 3.
- `mailauth` (postalsys) is a new server-only dependency. It must never be
  imported by `src/lib/verifier` or a client component.

## Not done

- DMARC policy is not looked up or shown; alignment is required instead.
- No test against a real provider-signed message (Google Workspace,
  Microsoft 365). The tests use a generated key, `example.com` and a fake
  resolver.
