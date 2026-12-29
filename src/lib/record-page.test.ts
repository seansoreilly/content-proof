import { afterEach, describe, expect, it, vi } from "vitest";
import { recordPageSnippet, recordPageUrl } from "@/lib/record-page";

const signature = "A".repeat(86);

describe("recordPageUrl", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("uses the configured public origin, without a trailing slash", () => {
    vi.stubEnv("NEXT_PUBLIC_VERIFY_BASE_URL", "https://records.example.com/");
    expect(recordPageUrl(signature)).toBe(`https://records.example.com/sig/${signature}`);
  });

  it("falls back to the page's own origin", () => {
    vi.stubEnv("NEXT_PUBLIC_VERIFY_BASE_URL", "");
    vi.stubGlobal("window", { location: { origin: "http://localhost:3100" } });
    expect(recordPageUrl(signature)).toBe(`http://localhost:3100/sig/${signature}`);
  });

  it("builds nothing from a value that is not a signature", () => {
    expect(recordPageUrl('"><script>')).toBeNull();
    expect(recordPageUrl("")).toBeNull();
  });
});

describe("recordPageSnippet", () => {
  it("is a plain link to the record page", () => {
    expect(recordPageSnippet(`https://records.example.com/sig/${signature}`)).toBe(
      `<a href="https://records.example.com/sig/${signature}">Verify this file on ContentProof</a>`,
    );
  });

  it("escapes the address so it cannot leave the attribute", () => {
    expect(recordPageSnippet('https://x.example/"><img>&')).toBe(
      '<a href="https://x.example/&quot;&gt;&lt;img&gt;&amp;">Verify this file on ContentProof</a>',
    );
  });
});
