import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FAILURE_MESSAGES, VerificationOutcome } from "@/components/verify/VerificationOutcome";

const at = Date.UTC(2026, 0, 2, 3, 4, 5);

describe("VerificationOutcome", () => {
  afterEach(cleanup);

  it("shows a verified service-only record with its log status", () => {
    render(
      <VerificationOutcome
        result={{ ok: true, keyId: "KEYID123", userSigned: false }}
        email="a@example.com"
        attestedMs={at}
        logStatus={{ kind: "included", index: 4, size: 9 }}
      />,
    );
    expect(screen.getByText("Attestation verified")).toBeTruthy();
    expect(screen.getByText("a@example.com")).toBeTruthy();
    expect(screen.getByTestId("user-signature").textContent).toContain("attestation by the service only");
    expect(screen.getByText("KEYID123")).toBeTruthy();
    expect(screen.getByTestId("log-status").textContent).toBe(
      "Included in the transparency log as entry 5 of 9; inclusion proof and signed tree head verified.",
    );
    expect(document.querySelector(`time[datetime="${new Date(at).toISOString()}"]`)).not.toBeNull();
  });

  it("says what a DKIM email record proves and what it does not", () => {
    render(
      <VerificationOutcome
        result={{
          ok: true,
          keyId: "KEYID123",
          userSigned: false,
          dkim: { domain: "example.com", selector: "s1", keyFingerprint: "F".repeat(43) },
        }}
        email="jane@example.com"
        attestedMs={at}
        logStatus={null}
      />,
    );
    expect(screen.getByTestId("dkim-attestation").textContent).toContain("signed by the mail system of example.com");
    expect(screen.getByText(/does not show that the organisation approved the file/)).toBeTruthy();
    expect(screen.queryByTestId("user-signature")).toBeNull();
    expect(document.querySelector(`a[href="/api/dkim-keys/${"F".repeat(43)}"]`)).not.toBeNull();
  });

  it("names the account holder's key for a user-signed record", () => {
    render(
      <VerificationOutcome
        result={{ ok: true, keyId: "KEYID123", userSigned: true, userKey: "USERKEY" }}
        email="a@example.com"
        attestedMs={at}
        logStatus={{ kind: "checking" }}
      />,
    );
    expect(screen.getByTestId("user-signature").textContent).toContain("Also signed by the account holder");
    expect(screen.getByText("USERKEY")).toBeTruthy();
    expect(screen.getByTestId("log-status").textContent).toBe("Checking the transparency log…");
  });

  it("warns when the account holder has revoked the record's key", () => {
    const revokedAt = Date.UTC(2026, 5, 7, 8, 9, 10);
    render(
      <VerificationOutcome
        result={{ ok: true, keyId: "KEYID123", userSigned: true, userKey: "USERKEY" }}
        email="a@example.com"
        attestedMs={at}
        logStatus={null}
        userKeyStatus={{ publicKey: "USERKEY", known: true, revokedAt }}
      />,
    );
    expect(screen.getByText("Attestation verified")).toBeTruthy();
    const line = screen.getByTestId("user-key-status");
    expect(line.textContent).toContain("The account holder revoked this key on ");
    expect(line.textContent).toContain(
      "Records it signed before then remain valid; anything presented as newer should be treated with suspicion.",
    );
    expect(line.querySelector(`time[datetime="${new Date(revokedAt).toISOString()}"]`)).not.toBeNull();
  });

  it("says nothing about the key when it is not revoked, unknown, or a different key", () => {
    const result = { ok: true, keyId: "KEYID123", userSigned: true, userKey: "USERKEY" };
    const statuses = [
      undefined,
      null,
      { publicKey: "USERKEY", known: true, revokedAt: null },
      { publicKey: "OTHERKEY", known: true, revokedAt: 5 },
    ];
    for (const userKeyStatus of statuses) {
      render(
        <VerificationOutcome
          result={result}
          email="a@example.com"
          attestedMs={at}
          logStatus={null}
          userKeyStatus={userKeyStatus}
        />,
      );
      expect(screen.getByText("Attestation verified")).toBeTruthy();
      expect(screen.queryByTestId("user-key-status")).toBeNull();
      cleanup();
    }
  });

  it("says what the email's domain publishes about the key", () => {
    const result = { ok: true, keyId: "KEYID123", userSigned: true, userKey: "USERKEY" };
    const cases = [
      { check: { status: "listed", domain: "example.com", dnssec: true }, text: "example.com lists this signing key in its DNS (_contentproof.example.com), DNSSEC-validated by the resolver. The domain vouches for the key for its accounts now, not for one person" },
      { check: { status: "listed", domain: "example.com", dnssec: false }, text: "example.com lists this signing key in its DNS (_contentproof.example.com). The domain" },
      { check: { status: "not-listed", domain: "example.com", dnssec: false }, text: "example.com publishes ContentProof signing keys, but not this one." },
      { check: { status: "unavailable", domain: "example.com" }, text: "Could not check whether example.com lists this signing key." },
    ] as const;
    for (const { check, text } of cases) {
      render(
        <VerificationOutcome result={result} email="a@example.com" attestedMs={at} logStatus={null} domainKey={check} />,
      );
      expect(screen.getByTestId("domain-key-status").textContent).toContain(text);
      cleanup();
    }
  });

  it("says nothing about the domain when it publishes no keys, does not apply, or the record is not user-signed", () => {
    const userSigned = { ok: true, keyId: "KEYID123", userSigned: true, userKey: "USERKEY" };
    for (const domainKey of [undefined, null, { status: "no-record", domain: "example.com" }, { status: "not-applicable", domain: "gmail.com" }] as const) {
      render(<VerificationOutcome result={userSigned} email="a@example.com" attestedMs={at} logStatus={null} domainKey={domainKey} />);
      expect(screen.queryByTestId("domain-key-status")).toBeNull();
      cleanup();
    }
    render(
      <VerificationOutcome
        result={{ ok: true, keyId: "KEYID123" }}
        email="a@example.com"
        attestedMs={at}
        logStatus={null}
        domainKey={{ status: "listed", domain: "example.com", dnssec: true }}
      />,
    );
    expect(screen.queryByTestId("domain-key-status")).toBeNull();
  });

  it("strips hidden characters from the address and says so", () => {
    render(
      <VerificationOutcome
        result={{ ok: true, keyId: "k" }}
        email={"\u202emoc.live@x"}
        attestedMs={at}
        logStatus={null}
      />,
    );
    expect(screen.getByText("moc.live@x", { exact: false }).textContent).toContain("(hidden characters removed)");
    expect(screen.queryByTestId("log-status")).toBeNull();
  });

  it("explains a failure", () => {
    render(
      <VerificationOutcome result={{ ok: false, reason: "hash-mismatch" }} email="" attestedMs={at} logStatus={null} />,
    );
    expect(screen.getByText("Not verified")).toBeTruthy();
    expect(screen.getByText(FAILURE_MESSAGES["hash-mismatch"])).toBeTruthy();
    expect(screen.queryByTestId("user-signature")).toBeNull();
  });
});
