import { describe, expect, it } from "vitest";
import { EMPTY_REGISTRY, buildIndex, findLicencesForDomain, findLicenceByNumber, findLookalikes, evaluateStatus, licenceDomainCoverage, registrableDomain, normalizeHost, validateRegistry, type RegistryDataset } from "./registry";
import { checkLicence, checkWarnings, checkStructure, type CheckContext } from "./checks";
import { scoreEvidence } from "./verify";

const CGA_ACTIVE = {
  id: "CGA:A", regulator: "CGA", regulatorName: "Curaçao Gaming Authority", jurisdiction: "CW",
  licensee: "Example Gaming N.V.", licenceNumber: "OGL/2024/1111/0001", status: "active" as const,
  issued: "2025-01-01", expires: "2030-01-01", domains: ["example.casino"], sourceUrl: "https://cga.cw/en/133i348441001"
};

const UKGC_EXAMPLE = {
  id: "UKGC:1", regulator: "UKGC", regulatorName: "UK Gambling Commission", jurisdiction: "GB",
  licensee: "Example Holdings Ltd", licenceNumber: "012345-R-000000-000", status: "active" as const,
  domains: ["example.co.uk"], sourceUrl: "https://www.gamblingcommission.gov.uk/public-register/businesses"
};

const UKGC_SUSPENDED = {
  ...UKGC_EXAMPLE, id: "UKGC:2", licensee: "Suspended Ltd", licenceNumber: "999999-R-000000-000", domains: ["suspended.example"], status: "adverse" as const
};

const CGA_CONDITIONAL = {
  ...CGA_ACTIVE, id: "CGA:C", status: "conditional" as const, statusDetail: "Assessment in progress", expires: "2026-06-09", domains: ["stake.com"], licensee: "Medium Rare N.V.", licenceNumber: "OGL/2024/1451/0918"
};

const dataset: RegistryDataset = {
  version: 2,
  generatedAt: new Date().toISOString(),
  licences: [CGA_ACTIVE, UKGC_EXAMPLE, UKGC_SUSPENDED, CGA_CONDITIONAL],
  regulators: [
    { code: "CGA", name: "Curaçao Gaming Authority", jurisdiction: "CW", coverage: "", sourceUrl: "https://cga.cw/en/133i348441001", licenceCount: 2, status: "synced" },
    { code: "UKGC", name: "UK Gambling Commission", jurisdiction: "GB", coverage: "", sourceUrl: "https://www.gamblingcommission.gov.uk/public-register/businesses", licenceCount: 2, status: "synced" }
  ],
  warnings: [{ domain: "scam.example", regulator: "MGA", regulatorName: "Malta Gaming Authority", reason: "MGA has no connection with this site.", sourceUrl: "https://www.mga.org.mt/player-hub/unauthorised-urls/" }]
};

function context(url: string): CheckContext {
  const parsed = new URL(url);
  return {
    url: parsed.toString(), hostname: normalizeHost(parsed.hostname), root: registrableDomain(parsed.hostname),
    now: Date.now(), registry: dataset, index: buildIndex(dataset), fetcher: (() => Promise.reject(new Error("network disabled in tests"))) as unknown as typeof fetch,
    cache: new Map()
  };
}

describe("registry model", () => {
  it("normalises hosts and registrable domains", () => {
    expect(normalizeHost("https://WWW.Example.CO.UK/path?q=1")).toBe("example.co.uk");
    expect(registrableDomain("play.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("a.b.example.com")).toBe("example.com");
  });
  it("indexes domains, licence numbers and licensees", () => {
    const index = buildIndex(dataset);
    expect(findLicencesForDomain(index, "www.example.casino")).toHaveLength(1);
    expect(findLicenceByNumber(index, "OGL/2024/1111/0001")).toHaveLength(1);
    expect(findLicenceByNumber(index, "1111")).toHaveLength(1);
  });
  it("evaluates status against the register expiry date", () => {
    expect(evaluateStatus({ status: "active", expires: "2030-01-01" }).kind).toBe("active");
    expect(evaluateStatus({ status: "active", expires: "2020-01-01" }).kind).toBe("expired");
    // A conditional/assessment licence stays conditional: regulators publish the outcome
    // separately, so a passed provisional date must not be read as a lapse.
    expect(evaluateStatus({ status: "conditional", expires: "2020-01-01" }).kind).toBe("conditional");
    expect(evaluateStatus({ status: "expired", expires: "2020-01-01" }).kind).toBe("expired");
    expect(evaluateStatus({ status: "adverse", expires: "2030-01-01" }).kind).toBe("adverse");
  });
  it("detects homoglyph and brand-combination lookalikes", () => {
    expect(findLookalikes("examp1e.casino", buildIndex(dataset)).length).toBeGreaterThan(0);
    expect(findLookalikes("example-casino-secure.com", buildIndex(dataset)).length).toBeGreaterThan(0);
    expect(findLookalikes("unrelated-domain.org", buildIndex(dataset))).toHaveLength(0);
  });
  it("rejects unsafe registry sources", () => {
    expect(() => validateRegistry({ licences: [{ ...CGA_ACTIVE, sourceUrl: "javascript:alert(1)" }] })).not.toThrow();
    const validated = validateRegistry({ licences: [{ ...CGA_ACTIVE, sourceUrl: "javascript:alert(1)" }] });
    expect(validated.licences).toHaveLength(0);
  });
});

describe("licence checks", () => {
  it("scores an active exact-domain licence strongly", () => {
    const result = checkLicence(context("https://example.casino/"));
    expect(result.status).toBe("ok");
    expect(result.evidence.some((item) => item.label.startsWith("Active licence"))).toBe(true);
    expect(scoreEvidence(result.evidence)).toBeGreaterThan(40);
  });
  it("handles a conditional CGA record without claiming active status", () => {
    const result = checkLicence(context("https://stake.com/"));
    expect(result.status).toBe("ok");
    expect(result.evidence.some((item) => item.label.includes("assessment status"))).toBe(true);
    expect(result.evidence.some((item) => item.label.startsWith("Active licence"))).toBe(false);
  });
  it("marks adverse status and expiry pass as negative evidence", () => {
    const adverse = checkLicence(context("https://suspended.example/"));
    expect(adverse.status).toBe("fail");
    expect(adverse.evidence.some((item) => item.weight <= -50)).toBe(true);
  });
  it("flags domains on regulator warning lists as decisive", () => {
    const warnings = checkWarnings(context("https://www.scam.example/"));
    expect(warnings.status).toBe("fail");
    expect(scoreEvidence(warnings.evidence)).toBeLessThan(20);
  });
  it("does not penalise an unknown but clean domain", () => {
    const result = checkLicence(context("https://unknown-casino.example/"));
    expect(result.status).toBe("info");
    expect(scoreEvidence(result.evidence)).toBe(0);
  });
  it("explains structural risk for .bet.br domains", () => {
    const result = checkStructure(context("https://brand.bet.br/"));
    expect(result.evidence.some((item) => item.id === "structure.betbr")).toBe(true);
  });
});

describe("diacritic-insensitive matching", () => {
  it("matches register names written with diacritics", async () => {
    const { buildIndex, findLicencesForEntity } = await import("./registry");
    const index = buildIndex({
      ...dataset,
      licences: [{ ...CGA_ACTIVE, id: "SE:1", regulator: "SPELINSPEKTIONEN", licensee: "Aktör Gaming AB" }]
    });
    expect(findLicencesForEntity(index, "Aktor Gaming AB").length).toBe(1);
    expect(findLicencesForEntity(index, "AKTÖR GAMING AB").length).toBe(1);
  });
});

describe("runScan regression: stake.com", () => {
  it("resolves an established operator to a licensed verdict and high score", async () => {
    const { runScan } = await import("./verify");
    const report = await runScan({
      url: "https://stake.com/casino/games/sweet-bonanza",
      registry: dataset,
      readPage: false,
      fetcher: (() => Promise.reject(new Error("network disabled in tests"))) as unknown as typeof fetch
    });
    expect(report.root).toBe("stake.com");
    expect(report.verdict).toBe("licensed");
    expect(report.score).toBeGreaterThanOrEqual(50);
    expect(report.licenceMatches.length).toBeGreaterThan(0);
  });
});

describe("warning matching precision", () => {
  it("never matches a warning to an unrelated licence that shares a prefix", () => {
    const warned = {
      ...CGA_ACTIVE, id: "CGA:W", licensee: "Revoked Ltd", licenceNumber: "OGL/2024/1790/1174",
      domains: ["revoked.example"], status: "adverse" as const
    };
    const withWarnings: RegistryDataset = {
      ...dataset,
      licences: [...dataset.licences, warned],
      warnings: [{ licenceNumber: "OGL/2024/1790/1174", licensee: "Revoked Ltd", regulator: "CGA", regulatorName: "Curaçao Gaming Authority", reason: "Licence revoked.", sourceUrl: "https://cga.cw/enforcement" }]
    };
    const parsed = new URL("https://stake.com");
    const ctx: CheckContext = {
      url: parsed.toString(), hostname: normalizeHost(parsed.hostname), root: registrableDomain(parsed.hostname),
      now: Date.now(), registry: withWarnings, index: buildIndex(withWarnings),
      fetcher: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch, cache: new Map()
    };
    const result = checkWarnings(ctx);
    expect(result.status).not.toBe("fail");
    expect(result.evidence.filter((item) => item.weight < 0)).toHaveLength(0);
  });

  it("still flags a warning that names the scanned licence", () => {
    const withWarnings: RegistryDataset = {
      ...dataset,
      warnings: [{ licenceNumber: "OGL/2024/1451/0918", licensee: "Medium Rare N.V.", regulator: "CGA", regulatorName: "Curaçao Gaming Authority", reason: "Licence revoked.", sourceUrl: "https://cga.cw/enforcement" }]
    };
    const parsed = new URL("https://stake.com");
    const ctx: CheckContext = {
      url: parsed.toString(), hostname: normalizeHost(parsed.hostname), root: registrableDomain(parsed.hostname),
      now: Date.now(), registry: withWarnings, index: buildIndex(withWarnings),
      fetcher: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch, cache: new Map()
    };
    const result = checkWarnings(ctx);
    expect(result.status).toBe("fail");
  });
});

describe("brand matching precision", () => {
  const brandContext = (url: string, registry: RegistryDataset = dataset): CheckContext => {
    const parsed = new URL(url);
    return {
      url: parsed.toString(), hostname: normalizeHost(parsed.hostname), root: registrableDomain(parsed.hostname),
      now: Date.now(), registry, index: buildIndex(registry),
      fetcher: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch, cache: new Map()
    };
  };

  it("does not brand-match a generic marketplace word", () => {
    const result = checkLicence(brandContext("https://casino.com"));
    expect(result.evidence.some((item) => item.label.includes("brand name"))).toBe(false);
  });

  it("does not treat the same brand on another country TLD as impersonation", () => {
    const licensed = { ...UKGC_EXAMPLE, id: "UKGC:BM", licensee: "Heads Up Ltd", domains: ["betmgm.co.uk"] };
    const registry: RegistryDataset = { ...dataset, licences: [...dataset.licences, licensed] };
    const ctx = brandContext("https://betmgm.nl", registry);
    expect(findLookalikes(ctx.hostname, ctx.index)).toHaveLength(0);
  });
});

describe("licence coverage for a scanned subdomain", () => {
  it("treats the registrable root of a www host as an exact register match", () => {
    const licence = { ...CGA_ACTIVE, id: "SE:L", licensee: "Roar Vegas Ltd", domains: ["leovegas.se"], regulator: "SPELINSPEKTIONEN" };
    expect(licenceDomainCoverage(licence, "leovegas.se", "www.leovegas.se")).toBe("exact");
    expect(licenceDomainCoverage(licence, "leovegas.se", "leovegas.se")).toBe("exact");
    // A register entry for leovegas.se covers shop.leovegas.se: same registrable domain.
    expect(licenceDomainCoverage(licence, "shop.leovegas.se", "shop.leovegas.se")).toBe("exact");
    // A different registrable domain that merely contains the brand is not covered.
    expect(licenceDomainCoverage(licence, "leovegas-shop.com", "leovegas-shop.com")).toBe("none");
  });
});
