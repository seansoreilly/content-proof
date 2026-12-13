import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
} from "node:crypto";
import { base64ToBytes, toBase64Url } from "@/lib/base64";
import { keyIdFromSpkiBase64, type PublicKeysJson } from "@/lib/keyset";

/**
 * Server-side key management. Keys are supplied as Base64 DER via environment
 * variables (PKCS#8 for the private key, SPKI for the public key).
 *
 * In production a missing key pair is a hard error raised when signing or
 * publishing keys is attempted (not at import time, so `next build` works
 * without secrets). In development a single throwaway pair is generated once
 * per process so that sign → verify works end to end.
 */
export interface SigningKeyPair {
  privateKey: KeyObject;
  publicKey: KeyObject;
  publicKeyBase64: string;
  keyId: string;
}

/**
 * The throwaway development pair lives on globalThis so every bundle layer in
 * a Next dev process (each route handler, server components) shares one key,
 * and a recompile does not mint a new key mid-session.
 */
const devPairKey = "__contentproofDevSigningPair" as const;
const devGlobal = globalThis as typeof globalThis & { [devPairKey]?: SigningKeyPair };

function toSigningKeyPair(privateKey: KeyObject, publicKey: KeyObject): SigningKeyPair {
  const publicKeyBase64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  return { privateKey, publicKey, publicKeyBase64, keyId: keyIdFromSpkiBase64(publicKeyBase64) };
}

export function getSigningKeyPair(): SigningKeyPair {
  const priv = process.env.ED25519_PRIVATE_KEY?.trim();
  const pub = process.env.ED25519_PUBLIC_KEY?.trim();

  if (priv && pub) {
    const privateKey = createPrivateKey({ key: Buffer.from(priv, "base64"), format: "der", type: "pkcs8" });
    const publicKey = createPublicKey({ key: Buffer.from(pub, "base64"), format: "der", type: "spki" });
    return toSigningKeyPair(privateKey, publicKey);
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "ED25519_PRIVATE_KEY and ED25519_PUBLIC_KEY must be configured in production"
    );
  }

  if (!devGlobal[devPairKey]) {
    console.warn(
      "[keys] ED25519 keys not configured; using a throwaway development key pair. " +
        "Signatures from this process cannot be verified after restart."
    );
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    devGlobal[devPairKey] = toSigningKeyPair(privateKey, publicKey);
  }
  return devGlobal[devPairKey];
}

/**
 * Whether the service key lives in Vercel KMS (see src/lib/service-signer.ts)
 * rather than in ED25519_PRIVATE_KEY. The public half still comes from
 * ED25519_PUBLIC_KEY, so the key set and key ids do not depend on KMS.
 */
export function isKmsSigningConfigured(): boolean {
  return Boolean(process.env.CONTENTPROOF_KMS_ISSUER_ID?.trim());
}

export type ServicePublicKey = Omit<SigningKeyPair, "privateKey">;

/**
 * The public half of the current service key: what the key set, key ids and
 * health checks need. With KMS signing configured, production needs only
 * ED25519_PUBLIC_KEY and no private key in the environment. Otherwise this is
 * the public half of getSigningKeyPair(), including its production error and
 * development fallback.
 */
export function getServicePublicKey(): ServicePublicKey {
  const pub = process.env.ED25519_PUBLIC_KEY?.trim();
  if (isKmsSigningConfigured()) {
    if (!pub) throw new Error("ED25519_PUBLIC_KEY must be configured when CONTENTPROOF_KMS_ISSUER_ID is set");
    const publicKey = createPublicKey({ key: Buffer.from(pub, "base64"), format: "der", type: "spki" });
    const publicKeyBase64 = publicKey.export({ type: "spki", format: "der" }).toString("base64");
    return { publicKey, publicKeyBase64, keyId: keyIdFromSpkiBase64(publicKeyBase64) };
  }
  const { publicKey, publicKeyBase64, keyId } = getSigningKeyPair();
  return { publicKey, publicKeyBase64, keyId };
}

/**
 * Historical public keys still accepted for verification after a rotation.
 * `ED25519_PUBLIC_KEYS_PREVIOUS` is a comma-separated list of Base64 SPKI DER.
 */
export function getHistoricalPublicKeys(): string[] {
  return (process.env.ED25519_PUBLIC_KEYS_PREVIOUS ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter((k) => k.length > 0);
}

/** The document served at `/.well-known/public-keys.json`. */
export function buildPublicKeysJson(): PublicKeysJson {
  const current = getServicePublicKey();
  const keys: PublicKeysJson["keys"] = {
    [current.keyId]: { keyId: current.keyId, algorithm: "Ed25519", publicKey: current.publicKeyBase64 },
  };
  for (const publicKey of getHistoricalPublicKeys()) {
    const keyId = keyIdFromSpkiBase64(publicKey);
    keys[keyId] = { keyId, algorithm: "Ed25519", publicKey };
  }
  return { current: current.keyId, keys };
}

/** Length of a raw Ed25519 public key; an SPKI DER encoding ends with these bytes. */
const RAW_PUBLIC_KEY_BYTES = 32;

let serviceRawKeysCache: { envKey: string; keys: ReadonlySet<string> } | null = null;

/**
 * Base64URL raw 32-byte public keys of every service key, current and
 * historical, in the format browsers use for their own user keys.
 *
 * The sign route checks every version 3 request against this set, so it is
 * memoised per process rather than rebuilt (and every SPKI re-decoded) on each
 * request. The cache is keyed on the env values it derives from, so a key
 * rotation or a test that stubs the env gets a fresh set. In development
 * without configured keys the throwaway pair is itself fixed for the process,
 * so caching it is safe. Errors (missing keys in production) are not cached.
 */
export function getServiceRawPublicKeys(): ReadonlySet<string> {
  // Whether a private key is set decides between the configured pair and the
  // development pair, so it is part of the key too (as a flag, not the secret).
  const envKey = [
    process.env.ED25519_PUBLIC_KEY?.trim() ?? "",
    process.env.ED25519_PUBLIC_KEYS_PREVIOUS ?? "",
    process.env.ED25519_PRIVATE_KEY?.trim() ? "1" : "0",
    isKmsSigningConfigured() ? "kms" : "",
  ].join("\n");
  if (serviceRawKeysCache?.envKey === envKey) return serviceRawKeysCache.keys;

  const spkiKeys = [getServicePublicKey().publicKeyBase64, ...getHistoricalPublicKeys()];
  const keys: ReadonlySet<string> = new Set(
    spkiKeys.map((spki) => toBase64Url(base64ToBytes(spki).slice(-RAW_PUBLIC_KEY_BYTES)))
  );
  serviceRawKeysCache = { envKey, keys };
  return keys;
}

/**
 * Generate a brand new Ed25519 key pair as Base64 DER strings. Nothing is
 * persisted; the caller updates the environment and redeploys.
 */
export function generateNewEd25519KeyPair(): { privateKey: string; publicKey: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}
