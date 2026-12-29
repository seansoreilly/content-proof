import { afterEach, describe, expect, it, vi } from "vitest";
import { recordPageUrl } from "@/lib/record-page";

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
