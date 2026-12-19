# ADR 0002: Domain-published account holder keys in DNS

Status: Accepted on 2026-12-13. Domain verification of signing keys is
implemented. Encrypting to a domain is a separate, later decision.

## Context

ADR 0001 chose browser-held account holder keys countersigned by the service
(record version 3). Its stated gap: a version 3 record proves that whoever
held `ukey` approved the statement, but only ContentProof asserts that `ukey`
belongs to the person behind the email. The upload page told users to
"publish this key somewhere you control" without saying where or how a
verifier would find it.

Businesses already prove control of a domain through DNS (DKIM, SPF, DMARC,
site verification). DKIM in particular answers the same question for email:
a domain publishes the public keys allowed to sign on its behalf. Nothing
equivalent is in common use for files. Using DNS here lets a business bind
its people's signing keys to its domain without trusting ContentProof for the
binding.

## Decision

### Record

A domain lists each account holder key it vouches for as one TXT record:

```
_contentproof.<domain>  TXT  "v=CP1; k=ed25519; p=<ukey>"
```

- `v=CP1` must be the first tag. `k=ed25519` and `p` are required. `p` is the
  same base64url raw 32-byte key the record carries in `u` and the upload page
  displays, so it can be pasted in directly.
- Unknown tags are ignored, so later versions can add some (for example an
  expiry or a note). A repeated tag rejects that TXT record.
- One record per key. Each browser has its own key, so a team publishes
  several. Unrelated TXT records at the same name are ignored.
- Keys are compared as decoded bytes, not strings.

### Which domain

The domain is taken from the record's email (`e`): the part after the last
`@`, lowercased, and it must be a plain ASCII hostname. There is no walking
up to a parent domain and no verifier-supplied domain. The email is covered
by both the account holder's signature and the service countersignature, so
nobody can attach someone else's record to a domain they control. The record
format does not change, and every existing version 3 record can be checked.

Google consumer domains (`gmail.com`, `googlemail.com`) are skipped without a
lookup: sign-in is Google only, and nobody can publish records there.

### Where the lookup runs

The verifier resolves the TXT records itself, so ContentProof is not in the
path that supplies the binding. The library takes an injected resolver
(`TxtResolver` in `src/lib/domain-key.ts`, exported from `src/lib/verifier`):

- The browser uses DNS over HTTPS JSON at `https://cloudflare-dns.com/dns-query`
  (CORS-enabled; the `AD` flag reports DNSSEC validation). The CSP's
  `connect-src` allows that origin.
- Node callers wrap `dns.promises.resolveTxt`. The verifier stays free of Node
  dependencies.

A same-origin API route was rejected: it would make ContentProof the source of
the DNS answer, the very party the binding is meant to be independent of.

### Outcomes

- `listed`: the domain lists the key (with whether DNSSEC validated it).
- `not-listed`: the domain publishes ContentProof keys, but not this one.
  Shown as a warning.
- `no-record`: the domain publishes none. Shown as nothing, as most domains
  will not have opted in.
- `unavailable`: the lookup failed. Never presented as a negative answer.
- `not-applicable`: consumer domain, unusable address, or no account holder
  key. No lookup.

The check is advisory. It never changes the verification verdict, in the same
way as the key revocation status.

## What it proves, and what it does not

- Proves: the domain's DNS, as answered at verification time, lists this key.
  Combined with the version 3 signatures: whoever controls the domain's DNS
  vouches for the key that approved this statement, and the account in the
  record is on that domain.
- Does not prove: that the key was listed when the record was signed. DNS
  keeps no history. Removing a record un-lists the key for old records too.
  The record's timestamp and the transparency log carry the history. UI copy
  says "now".
- Does not prove: which person on the domain signed. A signing key belongs to
  a browser, not an account, so anyone who signs in on that domain from the
  same browser signs with the listed key. The domain vouches for the key for
  its accounts, not for one address. UI copy says so.
- Does not prove: anything stronger than DNS integrity. Without DNSSEC a
  network attacker or a compromised resolver can forge the answer; the
  verifier reports whether the resolver says it DNSSEC-validated the answer
  (Cloudflare's AD flag; the browser does not validate it itself).
- Reach: corporate networks often block public DoH endpoints, so a verifier
  there may routinely get `unavailable`. That is reported as "could not
  check", never as a negative answer. Third-party verifiers can use their own
  resolver.
- Other public mail domains: a Google account on, say, `outlook.com` is shown
  the setup record for a domain it cannot control. Harmless; extending the
  consumer-domain list is a follow-up.
- Privacy: the verify page sends the email's domain (not the address) to
  Cloudflare's resolver. The verify page copy and the privacy policy say so.

## Not in this change

- `POST /api/verify` and the `/sig/<signature>` page do not run the domain
  check. Adding it server-side would make ContentProof the resolver; if added,
  it should be labelled as the service's view.
- Selectors (`<selector>._contentproof.<domain>`), key expiry tags and
  signing under a domain other than the email's.
- Encrypting to a domain (an `enc=x25519:` key in the same record family,
  used as an `age`/HPKE recipient). It needs browser encryption, key custody
  for a shared decryption key, and its own ADR.

## Consequences

- The upload page shows the exact TXT name and value for the signed-in
  account's domain and a "Check DNS" button; Gmail users are told a Workspace
  account on their own domain is needed.
- The verify page shows one line when the domain lists the key, or a warning
  when it lists other keys but not this one.
- Third-party verifiers can run the same check with
  `checkDomainKey(record.e, record.u, resolver)`.
