#!/usr/bin/env bash
# Anchor an archived log head in time with RFC 3161 timestamps from two
# independent public timestamp authorities (TSAs), or check existing ones.
#
#   scripts/timestamp-log-head.sh log-heads/<stamp>.json            # stamp and check
#   scripts/timestamp-log-head.sh --verify log-heads/<stamp>.json   # check only
#
# Each timestamp reply lands next to the head as <stamp>.<tsa>.tsr and covers
# the exact bytes of the committed .json file. It proves the file existed no
# later than the time the TSA signed, on the TSA's clock rather than
# ContentProof's or GitHub's. Two TSAs, so one going away or being distrusted
# does not void the anchor.
#
# Policy: a granted reply that does not verify fails the run (exit 1),
# since that is either an attack or a broken setup. A TSA that cannot be
# reached, refuses, or answers with something that is not a timestamp reply
# only warns: the head is still archived with whatever replies could
# be had, because losing a day's head to a TSA outage is worse than a head
# with one anchor or none. Plain bash, curl and openssl (present on GitHub's
# Ubuntu runners). CA_FILE overrides the system CA bundle.
set -euo pipefail

CA_FILE="${CA_FILE:-/etc/ssl/certs/ca-certificates.crt}"
# name=url. DigiCert and Sectigo both run free public RFC 3161 services whose
# replies chain to roots in the standard CA bundle.
TSAS=("digicert=http://timestamp.digicert.com" "sectigo=http://timestamp.sectigo.com")

verify_only=0
if [ "${1:-}" = "--verify" ]; then
  verify_only=1
  shift
fi
head_file="${1:-}"
if [ -z "$head_file" ] || [ ! -f "$head_file" ]; then
  echo "usage: $0 [--verify] <log-head.json>" >&2
  exit 2
fi
base="${head_file%.json}"

check() {
  local tsr="$1"
  if openssl ts -verify -data "$head_file" -in "$tsr" -CAfile "$CA_FILE" >/dev/null 2>&1; then
    local when
    when=$(openssl ts -reply -in "$tsr" -text 2>/dev/null | sed -n 's/^Time stamp: //p')
    echo "ok: $tsr verifies (signed $when)"
    return 0
  fi
  echo "::error::$tsr does not verify against $head_file" >&2
  return 1
}

status=0
if [ "$verify_only" -eq 1 ]; then
  found=0
  for tsr in "$base".*.tsr; do
    [ -e "$tsr" ] || continue
    found=1
    check "$tsr" || status=1
  done
  [ "$found" -eq 1 ] || echo "no timestamps for $head_file"
  exit "$status"
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
openssl ts -query -data "$head_file" -sha256 -cert -out "$work/query.tsq" 2>/dev/null

got=0
for entry in "${TSAS[@]}"; do
  name="${entry%%=*}"
  url="${entry#*=}"
  tsr="$base.$name.tsr"
  if ! curl -fsS --max-time 30 --retry 2 -H "Content-Type: application/timestamp-query" \
      --data-binary "@$work/query.tsq" "$url" -o "$work/$name.tsr"; then
    echo "::warning::Timestamp authority $name ($url) could not be reached; no $name timestamp today."
    continue
  fi
  # A refusal or a junk body is the authority being unavailable, like a
  # network error: warn and move on. Only a granted reply that then fails to
  # verify is treated as an attack or a broken setup.
  if ! openssl ts -reply -in "$work/$name.tsr" -text 2>/dev/null | grep -q '^Status: Granted'; then
    echo "::warning::Timestamp authority $name ($url) did not grant a timestamp; no $name timestamp today."
    continue
  fi
  mv "$work/$name.tsr" "$tsr"
  if check "$tsr"; then
    got=$((got + 1))
  else
    rm -f "$tsr"
    status=1
  fi
done

if [ "$got" -eq 0 ] && [ "$status" -eq 0 ]; then
  echo "::warning::No timestamp authority answered; $head_file is archived without a time anchor."
fi
exit "$status"
