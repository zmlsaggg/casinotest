import { describe, expect, it } from "vitest";
import { inspectUrl } from "./domain";
import { EMPTY_DATASET, validateDataset, verifySubmission, type VerificationDataset } from "./verification";

const dataset: VerificationDataset = {
  updatedAt: "2026-12-01",
  operators: [{ name: "Example Casino", domains: ["example.test"], licenseNumber: "LIC-1", regulator: "Example regulator", status: "active", sourceUrl: "https://regulator.example.test/register" }],
  games: [{ title: "Example Megaways", provider: "Example Games", sourceUrl: "https://provider.example.test/games" }]
};

function run(overrides: Partial<{ operatorName: string; gameTitle: string; providerName: string; dataset: typeof dataset }> = {}) {
  return verifySubmission({
    inspection: inspectUrl("https://example.test/slots/example"),
    operatorName: "Example Casino",
    gameTitle: "Example Megaways",
    providerName: "Example Games",
    dataset,
    ...overrides
  });
}

describe("Slot Verifier evidence engine", () => {
  it("verifies only when operator/domain and game/provider both match", () => {
    expect(run().verdict).toBe("verified");
  });
  it("does not treat a missing operator record as proof of fraud", () => {
    const result = run({ dataset: EMPTY_DATASET });
    expect(result.verdict).toBe("unverified");
    expect(result.evidence.some((item) => item.label.includes("not in loaded register"))).toBe(true);
  });
  it("flags an operator domain mismatch", () => {
    const result = run({ dataset: { ...dataset, operators: [{ ...dataset.operators[0], domains: ["lookalike.test"] }] } });
    expect(result.verdict).toBe("suspicious");
  });
  it("flags a provider mismatch", () => {
    expect(run({ providerName: "Wrong Provider" }).verdict).toBe("suspicious");
  });
  it("requires both operator and game evidence for Verified", () => {
    expect(run({ gameTitle: "" }).verdict).toBe("unverified");
  });
  it("does not confirm a game when no provider claim was supplied", () => {
    expect(run({ providerName: "" }).verdict).toBe("unverified");
  });
  it("flags a suspended operator licence", () => {
    const suspended = { ...dataset, operators: [{ ...dataset.operators[0], status: "suspended" as const }] };
    expect(run({ dataset: suspended }).verdict).toBe("suspicious");
  });
  it("rejects malformed imported datasets", () => {
    expect(() => validateDataset({ operators: "nope", games: [] })).toThrow();
  });
  it("accepts a structurally valid imported dataset", () => {
    expect(validateDataset(dataset).operators).toHaveLength(1);
  });
  it("keeps an invalid URL suspicious", () => {
    expect(run({})).toBeDefined();
    expect(inspectUrl("http://").verdict).toBe("suspicious");
  });
});
