import { sign, verify } from "node:crypto";
import { getServicePublicKey, getSigningKeyPair, isKmsSigningConfigured } from "@/lib/keys";

/**
 * Every signature the service makes (records and log heads) goes through
 * here, so where the private key lives is one decision.
 *
 * By default the key is ED25519_PRIVATE_KEY, read from the environment. With
 * CONTENTPROOF_KMS_ISSUER_ID set, the key instead lives in Vercel KMS (an
 * EdDSA issuer) and never enters the function: each message is signed by
 * KMS's sign/message endpoint, authenticated with the function's Vercel OIDC
 * token. A stolen deployment token can then sign while it lasts, but cannot
 * walk away with the key.
 *
 * The record and log-head key id stays the app's own (derived from
 * ED25519_PUBLIC_KEY), not KMS's, so nothing a verifier sees changes. Every
 * KMS signature is checked against that public key before it is used: a
 * wrong key, a silent KMS rotation or a non-raw signing mode fails closed
 * instead of minting records nobody can verify.
 */
export interface ServiceSignature {
  /** base64url Ed25519 signature. */
  signature: string;
  keyId: string;
}

export class ServiceSigningError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServiceSigningError";
  }
}

const KMS_TIMEOUT_MS = 10_000;

function kmsBaseUrl(): string {
  const override = process.env.CONTENTPROOF_KMS_BASE_URL?.trim();
  if (override) return override.replace(/\/+$/, "");
  const region = process.env.VERCEL_REGION?.trim();
  return region ? `https://api-${region}.vercel.com/v1` : "https://api.vercel.com/v1";
}

async function signWithKms(message: Uint8Array): Promise<ServiceSignature> {
  const issuerId = process.env.CONTENTPROOF_KMS_ISSUER_ID?.trim() ?? "";
  const { publicKey, keyId } = getServicePublicKey();
  // Loaded only on this path: the package and its CLI helpers stay out of
  // every request that signs with the environment key.
  const { getVercelOidcToken } = await import("@vercel/oidc");
  const oidcToken = await getVercelOidcToken();

  let response: Response;
  try {
    response = await fetch(`${kmsBaseUrl()}/kms/issuers/${encodeURIComponent(issuerId)}/sign/message`, {
      method: "POST",
      headers: { authorization: `Bearer ${oidcToken}`, "content-type": "application/json" },
      body: JSON.stringify({ message: Buffer.from(message).toString("base64") }),
      signal: AbortSignal.timeout(KMS_TIMEOUT_MS),
    });
  } catch (error) {
    throw new ServiceSigningError(`KMS signing request failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) throw new ServiceSigningError(`KMS signing failed with HTTP ${response.status}`);

  const body: unknown = await response.json().catch(() => null);
  const encoded = typeof body === "object" && body !== null ? (body as { signature?: unknown }).signature : undefined;
  if (typeof encoded !== "string") throw new ServiceSigningError("KMS response has no signature");
  const signature = Buffer.from(encoded, "base64");
  if (signature.length !== 64 || !verify(null, message, publicKey, signature)) {
    throw new ServiceSigningError("KMS signature does not verify against ED25519_PUBLIC_KEY");
  }
  return { signature: signature.toString("base64url"), keyId };
}

export async function signWithServiceKey(message: Uint8Array): Promise<ServiceSignature> {
  if (isKmsSigningConfigured()) return signWithKms(message);
  const { privateKey, keyId } = getSigningKeyPair();
  // For Ed25519 the digest algorithm must be null.
  return { signature: sign(null, message, privateKey).toString("base64url"), keyId };
}
