import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const track = vi.fn();
vi.mock("@/lib/analytics", () => ({ track }));

const { RecordPageShare } = await import("@/components/RecordPageShare");

const signature = "A".repeat(86);
const url = `https://records.example.com/sig/${signature}`;

function stubNavigator(members: Record<string, unknown>): void {
  for (const [name, value] of Object.entries(members)) {
    Object.defineProperty(navigator, name, { configurable: true, value });
  }
}

describe("RecordPageShare", () => {
  const writeText = vi.fn<(text: string) => Promise<void>>();
  const share = vi.fn<(data: ShareData) => Promise<void>>();

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_VERIFY_BASE_URL", "https://records.example.com");
    writeText.mockReset().mockResolvedValue();
    share.mockReset().mockResolvedValue();
    stubNavigator({ clipboard: { writeText }, share: undefined });
  });
  afterEach(cleanup);

  it("copies the record page address and records no address in analytics", async () => {
    render(<RecordPageShare signature={signature} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy record page link" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Record page link copied"));
    expect(writeText).toHaveBeenCalledWith(url);
    expect(track.mock.calls).toEqual([["copy_record", { target: "record_page" }]]);
  });

  it("copies an HTML link with no account details", async () => {
    render(<RecordPageShare signature={signature} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy HTML" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("HTML link copied"));
    expect(writeText).toHaveBeenCalledWith(`<a href="${url}">Verify this file on ContentProof</a>`);
    expect(track.mock.calls).toEqual([["copy_record", { target: "html_snippet" }]]);
  });

  it("offers the share sheet only where the browser has one", () => {
    render(<RecordPageShare signature={signature} />);
    expect(screen.queryByRole("button", { name: "Share record page" })).toBeNull();
    cleanup();

    stubNavigator({ share });
    render(<RecordPageShare signature={signature} />);
    fireEvent.click(screen.getByRole("button", { name: "Share record page" }));
    expect(share).toHaveBeenCalledWith({ title: "ContentProof record", url });
  });

  it("treats a closed share sheet as nothing, and reports other failures", async () => {
    stubNavigator({ share });
    share.mockRejectedValueOnce(Object.assign(new Error("closed"), { name: "AbortError" }));
    render(<RecordPageShare signature={signature} />);
    const button = screen.getByRole("button", { name: "Share record page" });
    fireEvent.click(button);
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();

    share.mockRejectedValueOnce(new Error("no"));
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toContain("Could not open sharing");
    expect(track).not.toHaveBeenCalled();
  });

  it("says so when the clipboard is blocked", async () => {
    writeText.mockRejectedValueOnce(new Error("denied"));
    render(<RecordPageShare signature={signature} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy record page link" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Could not copy");
    expect(track).not.toHaveBeenCalled();
  });
});
