# Service signing key: backup, rotation and recovery

This is about the service's Ed25519 key pair, which countersigns records
(`src/lib/crypto/ed25519.ts:54`) and signs transparency log tree heads
(`src/lib/log-head.ts:79`). It is not about the browser keys that account
holders sign with.

Statements with a file reference describe what the code does. The rest is
advice.

## What exists

| Where | What it holds |
|---|---|
| `ED25519_PRIVATE_KEY` | Private key, base64 PKCS#8 DER. The only input the service signs with (`src/lib/keys.ts:39`). |
| `ED25519_PUBLIC_KEY` | Public key, base64 SPKI DER. |
| `ED25519_PUBLIC_KEYS_PREVIOUS` | Comma-separated retired public keys, still accepted (`src/lib/keys.ts:70`). |
| `/.well-known/public-keys.json` | What verifiers trust: the current and previous public keys (`src/lib/keys.ts:78`). |
| `src/lib/production-keys.json` | Public keys pinned in the repository. The daily log archive checks against these (`scripts/verify-log-head.mjs:249`). |

A key id is derived from the public key (`src/lib/keyset.ts:23`), so it cannot
be chosen or reused for another key.

In production, signing and the key document fail if either of the pair is
missing (`src/lib/keys.ts:49`) or unreadable. The key document answers 503.

Two mistakes are **not** caught, so check for them by hand:

- The code does not check that the public key belongs to the private key. A
  mismatched pair signs records that do not verify.
- A previous key that is valid base64 but not a key is published as it is.
  Nothing verifies against it.

## Backup

The code has no backup, escrow or export for the private key. If the only copy
is the hosting environment variable, do not assume the host will show it to you
again (some hosts store secrets write-only).

- Keep one copy of the private key outside the host, in a password manager or
  encrypted offline storage, with access limited to whoever may rotate it.
- Never commit it, paste it into an issue or chat, or print it in CI logs.
- The public key needs no secret backup. It is in `src/lib/production-keys.json`
  and can be derived from the private key:

```bash
# private.der holds the decoded private key. Delete it afterwards.
openssl pkey -inform DER -in private.der -pubout -outform DER | base64
```

## Planned rotation

Order matters: pin the new public key **before** the service uses it, or the
next log archive run fails.

1. Generate a pair on a trusted machine with the command in the README under
   "Getting started". It prints both values to the terminal. Store the private
   key as above.
2. In a reviewed commit, add the new public key to
   `src/lib/production-keys.json` under its key id, and set `current` to it.
   Keep every old entry.
3. In the production environment, set `ED25519_PRIVATE_KEY` and
   `ED25519_PUBLIC_KEY` to the new values, and add the **old public key** to
   `ED25519_PUBLIC_KEYS_PREVIOUS`, keeping any already there.
4. Redeploy, so the new variables take effect.
5. Check:
   - `/.well-known/public-keys.json` lists the new key as `current` and still
     lists every old one.
   - `/api/health` reports the new `keyId`.
   - A record signed before the rotation still verifies.
   - A newly signed record verifies.
   - The next "Archive transparency log head" workflow run passes.

The step 2 key id can be worked out without the private key:

```bash
node -e "console.log(require('crypto').createHash('sha256').update(Buffer.from(process.argv[1],'base64')).digest('base64url').slice(0,16))" '<public key base64>'
```

## If the private key is lost

Records already issued keep verifying, because verification needs only public
keys. Nothing new can be signed until there is a new pair. Rotate as above; the
old public key is in `src/lib/production-keys.json` if the host has lost it.

The old private key cannot be reconstructed from anything the service stores.

## If the private key may have leaked

Whoever holds it can create records and tree heads that verify. The code has no
way to revoke a service key from a date, so there are two choices, and neither
is free:

- **Keep the old public key published.** Genuine old records keep verifying.
  So do forged ones, with any timestamp.
- **Leave it out of `ED25519_PUBLIC_KEYS_PREVIOUS`.** Forgeries stop verifying,
  and so does every genuine record signed with it (`unknown-key`).

A forged record does not appear in the transparency log unless the attacker can
also write to the log's storage. The verify page reports whether a record is in
the log, and archived tree heads in `log-heads/` show what the log held. That
helps to tell records apart but does not change the signature result.

Either way:

1. Rotate at once, and replace any other secret that may have leaked with it.
2. Keep the old entry in `src/lib/production-keys.json`. Archived heads are
   checked against it, and the archive job rejects a previous head signed by a
   key that is not pinned.
3. Decide which of the two choices to make, and tell users what happened.

A browser that is offline may use a saved copy of the key set for up to 30 days
(`src/lib/keyset-client.ts:5`), so a removed key can linger there. Online
verification always fetches the current set first.
