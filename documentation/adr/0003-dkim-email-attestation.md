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

`src/lib/dkim-attest.ts` accepts an email only when every one of these holds.
Rules 1 to 4 are read from what the DKIM signature covers, so nobody can
change them after sending; rule 5 is read from the raw headers and only
catches mistakes, since an uploader can delete an unsigned header:

1. A DKIM signature passes and its signing domain `d=` is exactly the From
   domain. Relaxed (organisational-domain) alignment is not enough: a mailing
   service's delegated subdomain, or a forgotten subdomain someone took over,
   must not vouch for every address on the parent domain, and a parent's key
   does not vouch for a subdomain's addresses. Not from a testing key (`t=y`),
   not expired, not rsa-sha1, not limited by `l=`.
2. That signature covers From, Subject, and To or Cc.
3. The signed Subject is exactly `contentproof-sign: <sha-256 hex>`.
4. The signed To or Cc has the attest address
   (`CONTENTPROOF_DKIM_ATTEST_ADDRESS`, default `attest@contentproof.app`) as
   an actual recipient, parsed as an address list: an address inside a
   display name or a comment does not count.
5. One From and one Subject, and not an automatic reply (`Auto-Submitted`).

The From address must also be plain ASCII (an internationalised address such
as one with a Cyrillic "а" could pass as a lookalike of a real domain; the
punycode A-label form is accepted and shown as written), and must pass the
same `ALLOWED_EMAIL_DOMAINS` rule as sign-in. When the upload names the file's
hash (`?hash=`), an email naming a different hash is refused before anything
is issued. DKIM key lookups use the system resolver with one 2-second
attempt, so a slow nameserver chosen by the sender cannot hold the function.

The feature is off unless `DKIM_ATTEST_ENABLED=true`: until then `/attest`
and the API return 404 and the landing page does not link them. Turn it on
only once the attest address receives mail (an MX record and a mailbox), or
every sender's email bounces.

Rules 3 and 4 defeat the obvious forgery: getting an organisation's
auto-responder or helpdesk to echo an attacker's hash back in a reply that
the organisation DKIM-signs. Such a reply is addressed to the attacker and
its Subject starts "Re:" or similar.

One email gives one record: every usable DKIM signature on it is claimed in
Redis (`NX`), keyed by SHA-256 of the signature bytes, so re-folding the
header or deleting one of two signatures does not make it look new. Uploading
the same email again returns the first record unchanged, and appends it to the
log then if the first upload could not (only once the first upload is a
minute old, so two concurrent uploads cannot both append it). The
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

## Known gaps

- Mailing-list reflection. A group at the domain that accepts posts from
  outsiders and re-sends them with the domain in From (Google Groups and
  similar rewrite From for DMARC) will DKIM-sign an attacker's Subject and Cc
  under the domain. Rules 3 and 4 do not stop it. A domain with such a group
  can be impersonated this way; the record cannot tell.
- Claims on a dual-signed email are made one signature at a time, and only
  signatures present in the upload are claimed. So a sender who uploads one
  copy carrying only signature A, then another carrying only signature B, gets
  two records for one email. That gives them nothing they could not get by
  sending two emails.
- Microsoft 365 (Exchange Online) may not cover To or Cc in its DKIM `h=`
  list. Then every such email is refused as `headers-not-signed`. It fails
  closed, but check a real Microsoft 365 message before relying on it.

## Not done

- DMARC policy is not looked up or shown; alignment is required instead.
- No test against a real provider-signed message (Google Workspace,
  Microsoft 365). The tests use a generated key, `example.com` and a fake
  resolver.
