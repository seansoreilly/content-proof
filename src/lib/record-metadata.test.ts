import { describe, expect, it } from "vitest";
import { recordPageMetadata } from "@/lib/record-metadata";

describe("record page metadata", () => {
  const metadata = recordPageMetadata();

  it("describes a record in the tab and in link previews", () => {
    expect(metadata.title).toBe("Record");
    expect(metadata.description).toContain("SHA-256 hash was submitted");
    expect(metadata.openGraph).toMatchObject({
      title: "Record – ContentProof",
      description: metadata.description,
    });
  });

  it("says what a record does not prove", () => {
    expect(metadata.description).toContain("It does not prove who wrote or owns the file.");
  });

  it("carries no address, hash or key", () => {
    const text = JSON.stringify(metadata);
    expect(text).not.toContain("@");
    expect(text).not.toMatch(/[A-Za-z0-9_-]{43}|[0-9a-f]{64}/);
  });

  it("keeps record pages, which show an email address, out of search results", () => {
    expect(recordPageMetadata().robots).toEqual({ index: false });
  });
});
