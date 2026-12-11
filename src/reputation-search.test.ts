import { describe, expect, it } from "vitest";
import { rootDomain } from "./reputation-search";
import { calculateTrustScore } from "./verification";

describe("domain reputation and trust scoring", () => {
  it("normalizes slot URLs to their registrable root domain", () => {
    expect(rootDomain("www.casino.example.co.uk")).toBe("example.co.uk");
    expect(rootDomain("play.example.com")).toBe("example.com");
  });
  it("weights official exact-domain licensing far above HTTPS", () => {
    const weak = calculateTrustScore([{ level: "info", label: "HTTPS enabled", detail: "TLS" }]);
    const strong = calculateTrustScore([
      { level: "info", label: "Operator found by exact domain", detail: "Exact regulator domain" },
      { level: "info", label: "Licensee, licence and domain match", detail: "Active official record" }
    ]);
    expect(strong - weak).toBeGreaterThan(60);
  });
  it("does not subtract points merely because evidence is absent", () => {
    expect(calculateTrustScore([])).toBe(25);
  });
});
