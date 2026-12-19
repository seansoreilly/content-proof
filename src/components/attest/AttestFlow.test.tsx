import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AttestFlow, readAttestResponse } from "@/components/attest/AttestFlow";
import type { SignatureRecord } from "@/lib/record";

const record: SignatureRecord = {
  v: 4,
  k: "AbCdEfGhIjKlMnOp",
  h: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
  e: "jane@example.com",
  t: 1_765_000_000_000,
  s: "S".repeat(86),
  d: "example.com",
  ds: "s1",
  dk: "K".repeat(43),
};

vi.mock("@/components/QrCodeGenerator", () => ({ QrCodeGenerator: () => <div data-testid="qr" /> }));
vi.mock("@/lib/hash", () => ({ sha256Hash: async () => "0".repeat(64) }));

describe("readAttestResponse", () => {
  it("reads an issued record", () => {
    expect(readAttestResponse(200, { record, logIndex: 3, replay: true })).toEqual({ record, logIndex: 3, replay: true });
  });

  it("passes the server's reason through and covers rate limits and junk", () => {
    expect(readAttestResponse(422, { error: "no-marker", message: "The subject must be exactly…" })).toEqual({
      error: "The subject must be exactly…",
    });
    expect(readAttestResponse(429, {})).toEqual({ error: "Too many attempts. Wait a minute and try again." });
    expect(readAttestResponse(200, { record: { v: 9 } })).toHaveProperty("error");
  });
});

describe("AttestFlow", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows the subject to send once the file is hashed, then the issued record", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ record, logIndex: 0, replay: false })));
    vi.stubGlobal("fetch", fetchMock);
    render(<AttestFlow attestAddress="attest@contentproof.test" />);
    expect(screen.getByTestId("attest-address").textContent).toBe("attest@contentproof.test");

    fireEvent.change(screen.getByLabelText("File to attest"), { target: { files: [new File(["x"], "a.pdf")] } });
    await waitFor(() => expect(screen.getByTestId("attest-subject").textContent).toBe(`contentproof-sign: ${"0".repeat(64)}`));

    fireEvent.change(screen.getByLabelText("Received email (.eml)"), {
      target: { files: [new File(["From: x"], "m.eml")] },
    });
    await waitFor(() => expect(screen.getByTestId("attest-result")).toBeTruthy());
    expect(screen.getByTestId("attest-log").textContent).toBe("Transparency log entry #0.");
    // The server checks the email against the chosen file before issuing anything.
    expect(fetchMock).toHaveBeenCalledWith(`/api/attest/dkim?hash=${"0".repeat(64)}`, expect.anything());
  });

  it("refuses a record for a different file than the one chosen", async () => {
    const other = { ...record, h: "_".repeat(42) + "w" };
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ record: other, logIndex: 0 }))));
    render(<AttestFlow attestAddress="attest@contentproof.test" />);
    fireEvent.change(screen.getByLabelText("File to attest"), { target: { files: [new File(["x"], "a.pdf")] } });
    await waitFor(() => expect(screen.getByTestId("attest-subject").textContent).toContain("contentproof-sign"));
    fireEvent.change(screen.getByLabelText("Received email (.eml)"), {
      target: { files: [new File(["From: x"], "m.eml")] },
    });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("different file"));
  });
});
