import { generateKeyPairSync } from "node:crypto";
import { dkimSign } from "mailauth";

/**
 * Test-only DKIM: a generated RSA key, a fake DNS zone and messages signed
 * with mailauth, all under example.com/.test names. No real email or DNS.
 */
export interface TestDkimKey {
  domain: string;
  selector: string;
  privateKeyPem: string;
  /** base64 SPKI DER, as published in the `p=` tag. */
  publicKeyB64: string;
}

export function makeDkimKey(domain = "example.com", selector = "s2026"): TestDkimKey {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return {
    domain,
    selector,
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKeyB64: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  };
}

/** A resolver answering TXT lookups for the given keys only. */
export function fakeResolver(
  keys: TestDkimKey[],
  extra: Record<string, string> = {}
): (name: string, rrtype: string) => Promise<string[][]> {
  const zone = new Map<string, string>(Object.entries(extra));
  for (const key of keys) zone.set(`${key.selector}._domainkey.${key.domain}`, `v=DKIM1; k=rsa; p=${key.publicKeyB64}`);
  return async (name, rrtype) => {
    const value = rrtype === "TXT" ? zone.get(name.toLowerCase()) : undefined;
    if (value === undefined) {
      const error = new Error(`queryTxt ENOTFOUND ${name}`) as Error & { code: string };
      error.code = "ENOTFOUND";
      throw error;
    }
    return [[value]];
  };
}

export interface TestMessage {
  from?: string;
  to?: string;
  cc?: string;
  subject?: string;
  body?: string;
  extraHeaders?: string[];
}

export function buildMessage({
  from = "Jane Citizen <jane@example.com>",
  to = "Jane <jane.personal@mail.example.net>",
  cc = "attest@contentproof.test",
  subject = "",
  body = "Attesting a file.\r\n",
  extraHeaders = [],
}: TestMessage): string {
  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    ...(cc ? [`Cc: ${cc}`] : []),
    `Subject: ${subject}`,
    "Date: Sat, 13 Dec 2026 08:00:00 +0000",
    "Message-ID: <test-1@example.com>",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    ...extraHeaders,
  ];
  return `${headers.join("\r\n")}\r\n\r\n${body}`;
}

export interface SignOptions {
  headerList?: string[];
  algorithm?: string;
  maxBodyLength?: number;
  expires?: Date;
}

/** Prepend a DKIM-Signature made with `key`. */
export async function signMessage(message: string, key: TestDkimKey, options: SignOptions = {}): Promise<string> {
  return `${await signatureHeader(message, key, options)}${message}`;
}

/** Just the DKIM-Signature header `key` would add to `message`, so tests can combine or drop signatures. */
export async function signatureHeader(message: string, key: TestDkimKey, options: SignOptions = {}): Promise<string> {
  const result = await dkimSign(message, {
    ...(options.expires ? { expires: options.expires } : {}),
    signatureData: [
      {
        signingDomain: key.domain,
        selector: key.selector,
        privateKey: key.privateKeyPem,
        ...(options.headerList ? { headerList: options.headerList } : {}),
        ...(options.algorithm ? { algorithm: options.algorithm } : {}),
        ...(options.maxBodyLength !== undefined ? { maxBodyLength: options.maxBodyLength } : {}),
      },
    ],
  });
  return result.signatures;
}
