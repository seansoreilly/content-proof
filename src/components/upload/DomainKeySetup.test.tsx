import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DomainKeySetup } from "@/components/upload/DomainKeySetup";
import { toBase64Url } from "@/lib/base64";
import { domainKeyTxtValue } from "@/lib/domain-key";

// A fake key, never a real one.
const KEY = toBase64Url(new Uint8Array(32).fill(3));

afterEach(cleanup);

describe("DomainKeySetup", () => {
  it("shows the TXT record to publish and checks it on request", async () => {
    const resolver = vi.fn(async () => ({ records: [domainKeyTxtValue(KEY)], authenticated: true }));
    render(<DomainKeySetup email="alice@example.com" publicKey={KEY} resolver={resolver} />);
    expect(screen.getByText("_contentproof.example.com")).toBeTruthy();
    expect(screen.getByText(`v=CP1; k=ed25519; p=${KEY}`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Check DNS" }));
    await waitFor(() =>
      expect(screen.getByTestId("domain-key-check").textContent).toBe(
        "Listed. Verifiers will see that example.com vouches for this key (DNSSEC-validated by the resolver)."
      )
    );
    expect(resolver).toHaveBeenCalledWith("_contentproof.example.com");
  });

  it("reports a missing record", async () => {
    const resolver = vi.fn(async () => ({ records: [], authenticated: false }));
    render(<DomainKeySetup email="alice@example.com" publicKey={KEY} resolver={resolver} />);
    fireEvent.click(screen.getByRole("button", { name: "Check DNS" }));
    await waitFor(() => expect(screen.getByTestId("domain-key-check").textContent).toContain("No ContentProof record"));
  });

  it("offers no record for a Gmail address", () => {
    render(<DomainKeySetup email="alice@gmail.com" publicKey={KEY} />);
    expect(screen.getByTestId("domain-key-setup").textContent).toContain("Google Workspace");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
