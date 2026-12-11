import { describe, expect, it } from "vitest";
import { inspectUrl } from "./domain";
import { EMPTY_DATASET, validateDataset, verifySubmission, type VerificationDataset } from "./verification";

const dataset: VerificationDataset = {
  updatedAt: new Date().toISOString().slice(0, 10),
  operators: [{
    name: "Example Holdings Ltd", tradingNames: ["Example Casino"], domains: ["example.test"],
    licenseNumber: "LIC-1", regulator: "Example regulator", status: "active",
    permittedActivities: ["Remote casino"], sourceUrl: "https://regulator.example.test/register"
  }],
  games: [{
    title: "Example Megaways", provider: "Example Games", sourceUrl: "https://provider.example.test/games",
    softwareVersion: "1.2.0", certificateReference: "CERT-123", digitalSignature: "sha256:abc", rtp: 96.2, testHouse: "TestLab"
  }],
  deniedUrls: []
};

function run(overrides: Partial<{ operatorName: string; legalEntity: string; licenseNumber: string; gameTitle: string; providerName: string; softwareVersion: string; digitalSignature: string; dataset: VerificationDataset }> & { url?: string } = {}) {
  const { url, ...claims } = overrides;
  return verifySubmission({
    inspection: inspectUrl(url ?? "https://example.test/slots/example"),
    operatorName: "Example Casino", legalEntity: "Example Holdings Ltd", licenseNumber: "LIC-1",
    gameTitle: "Example Megaways", providerName: "Example Games", softwareVersion: "", digitalSignature: "",
    dataset, ...claims
  });
}

describe("research-based casino and game evidence", () => {
  it("verifies only exact current operator/domain and game/provider matches", () => expect(run().verdict).toBe("verified"));
  it("finds the licensee automatically from the exact domain without manual operator details", () => {
    const result = run({ operatorName: "", legalEntity: "", licenseNumber: "" });
    expect(result.verdict).toBe("verified");
    expect(result.evidence.some((item) => item.label === "Operator found by exact domain")).toBe(true);
  });
  it("does not treat a missing operator record as proof of fraud", () => expect(run({ dataset: EMPTY_DATASET }).verdict).toBe("unverified"));
  it("flags an exact domain mismatch", () => expect(run({ dataset: { ...dataset, operators: [{ ...dataset.operators[0], domains: ["lookalike.test"] }] } }).verdict).toBe("suspicious"));
  it("flags a licence number mismatch", () => expect(run({ licenseNumber: "FAKE-9" }).verdict).toBe("suspicious"));
  it("flags a legal entity mismatch", () => expect(run({ legalEntity: "Different Ltd" }).verdict).toBe("suspicious"));
  it("flags an inactive licence", () => expect(run({ dataset: { ...dataset, operators: [{ ...dataset.operators[0], status: "suspended" }] } }).verdict).toBe("suspicious"));
  it("flags an out-of-scope licence", () => expect(run({ dataset: { ...dataset, operators: [{ ...dataset.operators[0], permittedActivities: ["B2B software"] }] } }).verdict).toBe("suspicious"));
  it("flags a provider mismatch", () => expect(run({ providerName: "Wrong Provider" }).verdict).toBe("suspicious"));
  it("flags software version and digital signature mismatches", () => {
    expect(run({ softwareVersion: "9.9" }).verdict).toBe("suspicious");
    expect(run({ digitalSignature: "sha256:wrong" }).verdict).toBe("suspicious");
  });
  it("flags a domain on the regulator's unauthorised URL list", () => {
    const result = run({ dataset: { ...dataset, deniedUrls: [{ domain: "example.test", regulator: "Regulator", reason: "Impersonation", sourceUrl: "https://regulator.example.test/warnings" }] } });
    expect(result.verdict).toBe("suspicious");
  });
  it("flags a lookalike hostname as a warning as well as a domain mismatch", () => {
    const result = run({ url: "https://examp1e.test", });
    expect(result.verdict).toBe("suspicious");
    expect(result.evidence.some((item) => item.label === "Possible lookalike domain")).toBe(true);
  });
  it("keeps stale data Unverified", () => expect(run({ dataset: { ...dataset, updatedAt: "2020-01-01" } }).verdict).toBe("unverified"));
  it("rejects malformed or unsafe dataset sources", () => {
    expect(() => validateDataset({ operators: "nope", games: [] })).toThrow();
    expect(() => validateDataset({ operators: [{ ...dataset.operators[0], sourceUrl: "javascript:alert(1)" }], games: [] })).toThrow();
  });
  it("accepts a valid enriched dataset", () => expect(validateDataset(dataset).games[0].certificateReference).toBe("CERT-123"));
});
