import { describe, expect, it } from "vitest";
import { inspectUrl, isSpecificGameUrl } from "./domain";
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
  it("classifies bare domains and generic pages as domain scans, not game scans", () => {
    expect(isSpecificGameUrl("stake.com")).toBe(false);
    expect(isSpecificGameUrl("https://stake.com/")).toBe(false);
    expect(isSpecificGameUrl("https://stake.com/?ref=home")).toBe(false);
    expect(isSpecificGameUrl("https://stake.com/sports")).toBe(true);
    expect(isSpecificGameUrl("https://stake.com/s")).toBe(true);
  });
  it("enables provider checks for every non-root path", () => {
    expect(isSpecificGameUrl("https://casino.example/slots/sweet-bonanza")).toBe(true);
    expect(isSpecificGameUrl("https://casino.example/s")).toBe(true);
    expect(isSpecificGameUrl("https://casino.example/game?id=123")).toBe(true);
  });
  it("verifies only exact current operator/domain and game/provider matches", () => expect(run().verdict).toBe("real"));
  it("does not penalize a casino homepage for having no slot or provider metadata", () => {
    const result = run({ url: "https://example.test/", gameTitle: "", providerName: "" });
    expect(result.verdict).toBe("real");
    expect(result.evidence.some((item) => /game details not supplied|provider claim not supplied|game not in loaded catalogue/i.test(item.label))).toBe(false);
    expect(result.evidence.some((item) => item.label === "Licensee, licence and domain match")).toBe(true);
  });
  it("does not mark a clean but unlisted homepage Fake", () => {
    const result = run({ url: "https://unknown.test/", gameTitle: "", providerName: "", dataset: EMPTY_DATASET });
    expect(result.verdict).toBe("no-enough-info");
  });
  it("finds the licensee automatically from the exact domain without manual operator details", () => {
    const result = run({ operatorName: "", legalEntity: "", licenseNumber: "" });
    expect(result.verdict).toBe("real");
    expect(result.evidence.some((item) => item.label === "Operator found by exact domain")).toBe(true);
  });
  it("matches Stake to the Curaçao regulator's exact-domain record without falsely claiming active status", () => {
    const stakeRecord: VerificationDataset = {
      updatedAt: "2026-12-10",
      operators: [{
        name: "Medium Rare N.V.", tradingNames: ["Stake"], domains: ["stake.com"],
        licenseNumber: "OGL/2024/1451/0918", regulator: "Curaçao Gaming Authority",
        status: "unknown", statusDetail: "CGA register says Assessment in progress; certificate portal says Active.",
        sourceUrl: "https://cga.cw/register/verify/OGL/2024/1451/0918",
        jurisdiction: "Curaçao", permittedActivities: ["B2C online casino"]
      }],
      games: [], deniedUrls: []
    };
    const result = run({ url: "https://stake.com/", operatorName: "", legalEntity: "", licenseNumber: "", gameTitle: "", providerName: "", dataset: stakeRecord });
    expect(result.verdict).toBe("no-enough-info");
    expect(result.evidence.some((item) => item.label === "Operator found by exact domain")).toBe(true);
    expect(result.evidence.some((item) => item.label === "Licence status: unknown" && item.detail.includes("Assessment in progress"))).toBe(true);
    expect(result.evidence.some((item) => item.label === "Operator not in loaded register")).toBe(false);
  });
  it("does not treat a missing operator record as proof of fraud", () => expect(run({ dataset: EMPTY_DATASET }).verdict).toBe("no-enough-info"));
  it("flags an exact domain mismatch", () => expect(run({ dataset: { ...dataset, operators: [{ ...dataset.operators[0], domains: ["lookalike.test"] }] } }).verdict).toBe("fake"));
  it("flags a licence number mismatch", () => expect(run({ licenseNumber: "FAKE-9" }).verdict).toBe("fake"));
  it("flags a legal entity mismatch", () => expect(run({ legalEntity: "Different Ltd" }).verdict).toBe("fake"));
  it("flags an inactive licence", () => expect(run({ dataset: { ...dataset, operators: [{ ...dataset.operators[0], status: "suspended" }] } }).verdict).toBe("fake"));
  it("flags an out-of-scope licence", () => expect(run({ dataset: { ...dataset, operators: [{ ...dataset.operators[0], permittedActivities: ["B2B software"] }] } }).verdict).toBe("fake"));
  it("flags a provider mismatch", () => expect(run({ providerName: "Wrong Provider" }).verdict).toBe("fake"));
  it("flags software version and digital signature mismatches", () => {
    expect(run({ softwareVersion: "9.9" }).verdict).toBe("fake");
    expect(run({ digitalSignature: "sha256:wrong" }).verdict).toBe("fake");
  });
  it("flags a domain on the regulator's unauthorised URL list", () => {
    const result = run({ dataset: { ...dataset, deniedUrls: [{ domain: "example.test", regulator: "Regulator", reason: "Impersonation", sourceUrl: "https://regulator.example.test/warnings" }] } });
    expect(result.verdict).toBe("fake");
  });
  it("flags a lookalike hostname as a warning as well as a domain mismatch", () => {
    const result = run({ url: "https://examp1e.test", });
    expect(result.verdict).toBe("fake");
    expect(result.evidence.some((item) => item.label === "Possible lookalike domain")).toBe(true);
  });
  it("keeps stale data Unverified", () => expect(run({ dataset: { ...dataset, updatedAt: "2020-01-01" } }).verdict).toBe("no-enough-info"));
  it("rejects malformed or unsafe dataset sources", () => {
    expect(() => validateDataset({ operators: "nope", games: [] })).toThrow();
    expect(() => validateDataset({ operators: [{ ...dataset.operators[0], sourceUrl: "javascript:alert(1)" }], games: [] })).toThrow();
  });
  it("accepts a valid enriched dataset", () => expect(validateDataset(dataset).games[0].certificateReference).toBe("CERT-123"));
});
