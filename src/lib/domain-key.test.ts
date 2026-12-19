import { describe, expect, it, vi } from "vitest";
import {
  checkDomainKey,
  domainKeyName,
  domainKeyTxtValue,
  dohTxtResolver,
  emailDomain,
  parseDomainKeyTxt,
  parseDohTxtData,
  type TxtResolver,
} from "@/lib/domain-key";
import { fromBase64Url, toBase64Url } from "@/lib/base64";

// Fake keys: fixed byte patterns, never a real account holder's key.
const KEY = toBase64Url(new Uint8Array(32).fill(7));
const OTHER = toBase64Url(new Uint8Array(32).fill(9));

function resolverOf(records: string[], authenticated = false): TxtResolver & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (name: string) => {
    calls.push(name);
    return { records, authenticated };
  }) as TxtResolver & { calls: string[] };
  fn.calls = calls;
  return fn;
}

describe("emailDomain", () => {
  it("returns the lowercased domain after the last @", () => {
    expect(emailDomain("Alice@Example.COM")).toBe("example.com");
    expect(emailDomain('"a@b"@sub.example.org')).toBe("sub.example.org");
  });

  it("rejects anything that is not a plain ASCII hostname", () => {
    for (const bad of ["no-at-sign", "a@", "a@localhost", "a@-bad.example", "a@bad-.example", "a@ex ample.com", "a@exämple.com", "a@example..com", `a@${"x".repeat(64)}.com`]) {
      expect(emailDomain(bad)).toBeNull();
    }
  });
});

describe("domainKeyName and domainKeyTxtValue", () => {
  it("builds the record name and value to publish", () => {
    expect(domainKeyName("example.com")).toBe("_contentproof.example.com");
    expect(domainKeyTxtValue(KEY)).toBe(`v=CP1; k=ed25519; p=${KEY}`);
  });
});

describe("parseDomainKeyTxt", () => {
  it("reads a well-formed record, ignoring spacing, tag case of values and unknown tags", () => {
    expect(parseDomainKeyTxt(`v=CP1; k=ed25519; p=${KEY}`)).toBe(KEY);
    expect(parseDomainKeyTxt(`v=CP1;k=ed25519;p=${KEY};note=sales team`)).toBe(KEY);
    expect(parseDomainKeyTxt(`  v=CP1 ;  p=${KEY} ; k=ed25519 ;`)).toBe(KEY);
  });

  it("rejects records that are not ContentProof key records", () => {
    for (const bad of [
      "v=spf1 -all",
      `k=ed25519; v=CP1; p=${KEY}`, // v must come first
      `v=CP2; k=ed25519; p=${KEY}`,
      `v=CP1; k=rsa; p=${KEY}`,
      `v=CP1; p=${KEY}`, // k is required
      "v=CP1; k=ed25519; p=short",
      `v=CP1; k=ed25519; p=${KEY}; p=${OTHER}`, // duplicate tag
      `v=CP1; k=ed25519; p=${KEY.slice(0, 42)}+`,
    ]) {
      expect(parseDomainKeyTxt(bad)).toBeNull();
    }
  });
});

describe("parseDohTxtData", () => {
  it("joins the quoted strings of one TXT record and unescapes them", () => {
    expect(parseDohTxtData('"v=CP1; k=ed25519; " "p=abc"')).toBe("v=CP1; k=ed25519; p=abc");
    expect(parseDohTxtData('"say \\"hi\\" \\\\ \\059"')).toBe('say "hi" \\ ;');
    expect(parseDohTxtData("unquoted text")).toBe("unquoted text");
  });
});

describe("checkDomainKey", () => {
  it("reports a key the email's domain lists, with the DNSSEC flag", async () => {
    const resolver = resolverOf(["v=spf1 -all", domainKeyTxtValue(OTHER), domainKeyTxtValue(KEY)], true);
    expect(await checkDomainKey("alice@Example.com", KEY, resolver)).toEqual({
      status: "listed",
      domain: "example.com",
      dnssec: true,
    });
    expect(resolver.calls).toEqual(["_contentproof.example.com"]);
  });

  it("compares decoded key bytes, not strings", async () => {
    // Same 32 bytes, different (non-canonical) final character.
    const bytes = fromBase64Url(KEY);
    // The last of 43 characters carries 4 data bits and 2 padding bits; flip a padding bit.
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const variant = KEY.slice(0, 42) + alphabet[alphabet.indexOf(KEY[42]) ^ 1];
    expect(variant).not.toBe(KEY);
    expect(fromBase64Url(variant)).toEqual(bytes);
    const resolver = resolverOf([domainKeyTxtValue(variant)]);
    expect((await checkDomainKey("a@example.com", KEY, resolver)).status).toBe("listed");
  });

  it("separates 'publishes other keys' from 'publishes nothing'", async () => {
    expect(await checkDomainKey("a@example.com", KEY, resolverOf([domainKeyTxtValue(OTHER)]))).toEqual({
      status: "not-listed",
      domain: "example.com",
      dnssec: false,
    });
    expect(await checkDomainKey("a@example.com", KEY, resolverOf(["v=spf1 -all"]))).toEqual({
      status: "no-record",
      domain: "example.com",
    });
    expect(await checkDomainKey("a@example.com", KEY, resolverOf([]))).toEqual({
      status: "no-record",
      domain: "example.com",
    });
  });

  it("reports unavailable, never not-listed, when the lookup fails", async () => {
    const failing: TxtResolver = async () => {
      throw new Error("SERVFAIL");
    };
    expect(await checkDomainKey("a@example.com", KEY, failing)).toEqual({ status: "unavailable", domain: "example.com" });
  });

  it("does not look up Google consumer domains, bad addresses or bad keys", async () => {
    const resolver = resolverOf([domainKeyTxtValue(KEY)]);
    expect(await checkDomainKey("a@gmail.com", KEY, resolver)).toEqual({ status: "not-applicable", domain: "gmail.com" });
    expect(await checkDomainKey("a@GoogleMail.com", KEY, resolver)).toEqual({
      status: "not-applicable",
      domain: "googlemail.com",
    });
    expect(await checkDomainKey("nobody", KEY, resolver)).toEqual({ status: "not-applicable", domain: null });
    expect(await checkDomainKey("a@example.com", "not-a-key", resolver)).toEqual({
      status: "not-applicable",
      domain: "example.com",
    });
    expect(await checkDomainKey("a@example.com", undefined, resolver)).toEqual({
      status: "not-applicable",
      domain: "example.com",
    });
    expect(resolver.calls).toEqual([]);
  });
});

describe("dohTxtResolver", () => {
  function respond(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/dns-json" } });
  }

  it("queries the DoH JSON endpoint and returns TXT answers and the AD flag", async () => {
    const fetchImpl = vi.fn(async () =>
      respond({
        Status: 0,
        AD: true,
        Answer: [
          { name: "_contentproof.example.com", type: 5, data: "alias.example.net." },
          { name: "_contentproof.example.com", type: 16, data: '"v=CP1; k=ed25519; " "p=abc"' },
        ],
      })
    );
    const resolve = dohTxtResolver({ fetch: fetchImpl as typeof fetch });
    expect(await resolve("_contentproof.example.com")).toEqual({
      records: ["v=CP1; k=ed25519; p=abc"],
      authenticated: true,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://cloudflare-dns.com/dns-query?name=_contentproof.example.com&type=TXT",
      expect.objectContaining({ headers: { accept: "application/dns-json" }, signal: expect.any(AbortSignal) })
    );
  });

  it("treats NXDOMAIN and an empty answer as no records", async () => {
    for (const body of [{ Status: 3, AD: false }, { Status: 0, AD: true }]) {
      const resolve = dohTxtResolver({ fetch: vi.fn(async () => respond(body)) as typeof fetch });
      expect((await resolve("_contentproof.example.com")).records).toEqual([]);
    }
  });

  it("throws on SERVFAIL, HTTP errors, bad bodies and network failure", async () => {
    const cases: Array<() => Promise<Response>> = [
      async () => respond({ Status: 2 }),
      async () => respond({ error: "x" }, 500),
      async () => new Response("<html>", { status: 200 }),
      async () => respond({ Status: 0, Answer: "nope" }),
      async () => {
        throw new TypeError("offline");
      },
    ];
    for (const impl of cases) {
      const resolve = dohTxtResolver({ fetch: vi.fn(impl) as typeof fetch });
      await expect(resolve("_contentproof.example.com")).rejects.toThrow();
    }
  });

  it("gives up after the timeout, so checkDomainKey reports unavailable instead of hanging", async () => {
    const hang = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
        })
    );
    const resolve = dohTxtResolver({ fetch: hang as unknown as typeof fetch, timeoutMs: 20 });
    await expect(resolve("_contentproof.example.com")).rejects.toThrow();
    expect(await checkDomainKey("a@example.com", KEY, resolve)).toEqual({ status: "unavailable", domain: "example.com" });
  });
});
