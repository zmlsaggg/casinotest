/**
 * Verdict regressions taken from live scans.
 *
 * Every case here was produced by the real internet, not imagined: the no-relay
 * CI scan (`src/live.test.ts`) surfaced a licensed operator being labelled fake
 * purely because its Trustpilot page collects withdrawal complaints, which every
 * large casino has.
 */
import { describe, expect, it } from "vitest";
import { decideVerdict } from "./verify";
import type { EvidenceItem } from "./checks";
import { EMPTY_REGISTRY, buildIndex } from "./registry";

function evidence(overrides: Partial<EvidenceItem> & Pick<EvidenceItem, "id" | "checkId" | "label">): EvidenceItem {
  return {
    state: "info",
    detail: "fixture",
    source: "network",
    weight: 0,
    checkedAt: new Date("2026-12-12T00:00:00Z").toISOString(),
    ...overrides
  };
}

const base = {
  licenceMatches: [],
  hostname: "stake.com",
  root: "stake.com",
  index: buildIndex(EMPTY_REGISTRY)
};

describe("verdict follows named evidence, not complaint volume", () => {
  it("does not call a licensed operator fake for negative review themes", () => {
    // Exactly what the live scan returned for stake.com: register record, clean
    // threat feeds, live page, Trustpilot 78/100 — and five complaint themes.
    const result = decideVerdict({
      ...base,
      evidence: [
        evidence({ id: "licence.cga", checkId: "licence", label: "Licence on file, assessment status: CGA", state: "ok", weight: 22 }),
        evidence({ id: "entity.legal", checkId: "entity", label: "Legal entity matches the register record", state: "ok", weight: 10 }),
        evidence({ id: "threat.clean", checkId: "threat", label: "No malware or phishing listing", state: "ok", weight: 8 }),
        evidence({ id: "publisher.live", checkId: "publisher", label: "Live casino page served at this domain", state: "ok", weight: 6 }),
        evidence({ id: "review.rating", checkId: "reputation", label: "Trustpilot published rating 78/100", state: "ok", weight: 6 }),
        evidence({ id: "review.negative", checkId: "reputation", label: "Negative review themes (5)", state: "warn", weight: -22 })
      ]
    });
    expect(result.verdict).not.toBe("fake");
  });

  it("keeps an explicit scam warning decisive", () => {
    const result = decideVerdict({
      ...base,
      hostname: "hotskins31.ai",
      root: "hotskins31.ai",
      evidence: [
        evidence({ id: "review.scamwarning", checkId: "reputation", label: "Scam warning naming this domain", state: "fail", weight: -35 }),
        evidence({ id: "publisher.live", checkId: "publisher", label: "Live casino page served at this domain", state: "ok", weight: 6 })
      ]
    });
    expect(result.verdict).toBe("fake");
  });
});
