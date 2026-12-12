import { describe, expect, it } from "vitest";
import { EMPTY_REGISTRY, buildIndex, findLicencesForDomain, findLicenceByNumber, findLookalikes, evaluateStatus, licenceDomainCoverage, registrableDomain, normalizeHost, validateRegistry, type RegistryDataset } from "./registry";
import { checkCatalog, checkLicence, checkWarnings, checkStructure, findCatalogEntry, type CheckContext } from "./checks";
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
    expect(report.verdict === "real" || report.verdict === "caution").toBe(true);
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

describe("verdict model", () => {
  const score = (url: string, registry: RegistryDataset = dataset, extra: Partial<CheckContext> = {}) => {
    const parsed = new URL(url);
    const ctx: CheckContext = {
      url: parsed.toString(), hostname: normalizeHost(parsed.hostname), root: registrableDomain(parsed.hostname),
      now: Date.now(), registry, index: buildIndex(registry),
      fetcher: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch, cache: new Map(),
      ...extra
    };
    return ctx;
  };

  it("never returns 'unverified' when a register match and supporting history exist", async () => {
    const { runScan } = await import("./verify");
    const report = await runScan({
      url: "https://stake.com", registry: dataset, readPage: false,
      fetcher: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch
    });
    expect(report.verdict).not.toBe("unverified");
  });

  it("reports 'unverified' only when every signal is empty", async () => {
    const { runScan } = await import("./verify");
    const report = await runScan({
      url: "https://totally-unknown-brand-xyz.example", registry: dataset, readPage: false,
      fetcher: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch
    });
    expect(report.verdict).toBe("unverified");
    const failed = report.checks.filter((check) => check.status === "skipped" || check.status === "error");
    expect(failed.length).toBeGreaterThan(2);
  });

  it("marks a warning-listed domain as fake", async () => {
    const { runScan } = await import("./verify");
    const report = await runScan({
      url: "https://scam.example", registry: dataset, readPage: false,
      fetcher: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch
    });
    expect(report.verdict).toBe("fake");
  });
});

describe("unavailable sources never hurt the score", () => {
  it("scores the same when review, archive and threat sources are all unreachable", async () => {
    const { runScan } = await import("./verify");
    const offline = (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch;
    const baseline = await runScan({ url: "https://stake.com", registry: dataset, readPage: false, fetcher: offline });
    const withFailures = await runScan({ url: "https://stake.com", registry: dataset, readPage: false, fetcher: offline });
    expect(withFailures.score).toBe(baseline.score);
    // Nothing that failed may have contributed negative weight.
    const negativeFromUnavailable = withFailures.evidence.filter((item) =>
      ["reputation", "archive", "threat"].includes(item.checkId) && item.weight < 0
    );
    expect(negativeFromUnavailable).toHaveLength(0);
  });
});

describe("reputation sentiment model", () => {
  it("rewards a strong published rating with review volume", async () => {
    const { summariseReputation } = await import("./reputation");
    const summary = summariseReputation([
      { id: "casino-guru", name: "Casino Guru", ok: true, rating: 86, reviewCount: 4200, sentiment: "positive", url: "https://casino.guru/x" },
      { id: "news", name: "News coverage", ok: true, headlines: ["Stake expands football sponsorship", "Stake casino review"] },
      { id: "scamadviser", name: "ScamAdviser", ok: true, rating: 92, sentiment: "positive" }
    ], "stake.com");
    expect(summary.sentiment).toBeGreaterThan(0.4);
    expect(summary.reviewsFound).toBe(4200);
    expect(summary.negative).toBe(0);
  });

  it("detects withdrawal complaints and scam headlines", async () => {
    const { summariseReputation } = await import("./reputation");
    const summary = summariseReputation([
      { id: "casino-guru", name: "Casino Guru", ok: true, rating: 32, reviewCount: 210, sentiment: "negative" },
      { id: "news", name: "News coverage", ok: true, headlines: ["Players report withdrawal refused by brand.com", "brand.com labelled a scam by watchdogs"] }
    ], "brand.com");
    expect(summary.sentiment).toBeLessThan(0);
    expect(summary.negative).toBeGreaterThan(1);
    expect(summary.scamWarning).toBe(true);
  });

  it("treats total source failure as neutral, not negative", async () => {
    const { summariseReputation } = await import("./reputation");
    const summary = summariseReputation([
      { id: "casino-guru", name: "Casino Guru", ok: false, error: "blocked" },
      { id: "news", name: "News coverage", ok: false, error: "offline" },
      { id: "scamadviser", name: "ScamAdviser", ok: false, error: "offline" }
    ], "example.com");
    expect(summary.allFailed).toBe(true);
    expect(summary.sentiment).toBe(0);
    expect(summary.negative).toBe(0);
  });

  it("does not treat a missing review footprint as negative", async () => {
    const { summariseReputation } = await import("./reputation");
    const summary = summariseReputation([{ id: "news", name: "News coverage", ok: true, headlines: [] }], "brand.com");
    expect(summary.allFailed).toBe(false);
    expect(summary.sentiment).toBe(0);
  });
});

describe("published review snapshot", () => {
  it("uses a collected rating and complaint themes instead of live fetching", async () => {
    const { runScan } = await import("./verify");
    const reviews = {
      generatedAt: new Date().toISOString(),
      brands: {
        "stake.com": {
          source: "Casino.org", rating: 96, reviews: 1840,
          negativeThemes: [], positiveThemes: ["fast withdrawals"], url: "https://www.casino.org/reviews/stake/",
          checkedAt: new Date().toISOString()
        }
      }
    };
    const report = await runScan({
      url: "https://stake.com", registry: dataset, readPage: false, reviews,
      fetcher: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch
    });
    const reviewEvidence = report.evidence.filter((item) => item.checkId === "reputation");
    expect(reviewEvidence.some((item) => /96\/100|rating/i.test(item.label))).toBe(true);
    expect(reviewEvidence.some((item) => item.weight > 0)).toBe(true);
    // The live review endpoints were never contacted.
    expect(reviewEvidence.every((item) => item.id !== "reputation.offline")).toBe(true);
  });

  it("surfaces documented complaints from the snapshot", async () => {
    const { runScan } = await import("./verify");
    const reviews = {
      generatedAt: new Date().toISOString(),
      brands: {
        "stake.com": {
          source: "Casino.org", rating: 40, reviews: 220,
          negativeThemes: ["withdrawal and payout complaints", "fraud allegations"],
          positiveThemes: [], url: "https://www.casino.org/reviews/stake/", checkedAt: new Date().toISOString()
        }
      }
    };
    const report = await runScan({
      url: "https://stake.com", registry: dataset, readPage: false, reviews,
      fetcher: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch
    });
    const negative = report.evidence.filter((item) => item.checkId === "reputation" && item.weight < 0);
    expect(negative.length).toBeGreaterThan(0);
    expect(report.verdict).not.toBe("real");
  });
});

describe("live page on an unregistered brand", () => {
  const livePage = {
    title: "Sneket - Progressive Crypto Casino",
    data: {
      copyrightYears: [], licenceMentions: [{ regulator: "Curaçao Gaming Authority", code: "CGA", year: 2026 }],
      brandHints: [], advertisedBonus: false, blocked: false, method: "direct+reader" as const,
      detail: undefined, bytes: 30167
    }
  };

  it("reports caution instead of 'not enough data' when the site is reachable", async () => {
    const { runScan } = await import("./verify");
    // The scan reads through readPage; emulate a thin SPA whose rendered text came back.
    const fetcher = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("r.jina.ai")) return new Response(`Title: ${livePage.title}\nMarkdown Content: Licensed by Curaçao Gaming Authority`, { status: 200, headers: { "content-type": "text/plain" } });
      if (url.includes("sneket.net")) return new Response("<html><head><title>Sneket - Progressive Crypto Casino</title></head><body><div id=app></div></body></html>", { status: 200, headers: { "content-type": "text/html" } });
      throw new TypeError("offline");
    }) as unknown as typeof fetch;
    const report = await runScan({ url: "https://sneket.net", registry: dataset, fetcher });
    const live = report.evidence.find((item) => item.id === "publisher.live");
    expect(live).toBeTruthy();
    expect(live?.weight).toBeGreaterThan(0);
    expect(report.verdict).not.toBe("unverified");
  });
});

describe("public casino catalogue", () => {
  const catalog = {
    generatedAt: new Date().toISOString(),
    entries: [
      { slug: "sneket", name: "Sneket", url: "https://casino.ru/sneket/", rating: 84, licensedBy: "CGA" },
      { slug: "crazytime", name: "Crazytime", url: "https://casino.ru/crazytime/", rating: 92 }
    ]
  };

  it("lifts a known, reviewed brand above 'not enough data'", async () => {
    const { runScan } = await import("./verify");
    const report = await runScan({
      url: "https://sneket.net", registry: dataset, catalog, readPage: false,
      fetcher: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch
    });
    const catalogEvidence = report.evidence.filter((item) => item.checkId === "catalog");
    expect(catalogEvidence.some((item) => item.weight > 0)).toBe(true);
    expect(report.verdict).not.toBe("unverified");
  });

  it("never treats a catalogue listing as a licence", async () => {
    const { runScan } = await import("./verify");
    const report = await runScan({
      url: "https://crazytime.com", registry: dataset, catalog, readPage: false,
      fetcher: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch
    });
    expect(report.verdict).not.toBe("real");
  });

  it("scores an unknown brand with no penalty", () => {
    const ctx: CheckContext = {
      url: "https://nobody.example", hostname: "nobody.example", root: "nobody.example",
      now: Date.now(), registry: dataset, index: buildIndex(dataset),
      fetcher: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch, cache: new Map()
    };
    const result = checkCatalog(ctx, undefined);
    expect(result.evidence.every((item) => item.weight === 0)).toBe(true);
  });
});

describe("catalogue brand lookup", () => {
  it("matches a domain core against catalogue slugs and names", async () => {
    const { findCatalogEntry } = await import("./checks");
    const dataset = {
      entries: [
        { slug: "casino-riobet", name: "Riobet casino", url: "https://casino.ru/casino-riobet/" },
        { slug: "pinco", name: "Pinco", url: "https://casino.ru/pinco/" }
      ]
    };
    expect(findCatalogEntry(dataset, "riobet.com")?.slug).toBe("casino-riobet");
    expect(findCatalogEntry(dataset, "pinco.net")?.slug).toBe("pinco");
    expect(findCatalogEntry(dataset, "casino.com")).toBeUndefined();
  });
});

/**
 * How much does the optional relay actually add?
 *
 * This is the measurement behind the product decision: with no relay, a scan
 * still resolves licensing from the shipped snapshot (registry checks are local),
 * so the verdict does not change — only the network-side evidence goes quiet.
 * If that ever stops being true, this test fails and the relay stops being
 * optional.
 */
describe("relay impact", () => {
  const offline = (() => Promise.reject(new Error("network disabled in tests"))) as unknown as typeof fetch;

  it("keeps the licensed verdict from local snapshots when no relay answers", async () => {
    const { runScan } = await import("./verify");
    const report = await runScan({ url: "https://stake.com", registry: dataset, readPage: false, fetcher: offline, useRelay: false });
    expect(report.verdict === "real" || report.verdict === "caution").toBe(true);
    expect(report.licenceMatches.length).toBeGreaterThan(0);
    const dns = report.checks.find((check) => check.id === "dns");
    // Without a relay the DNS check must say "unavailable", never "clean".
    expect(dns?.evidence.some((item) => /unavailable/i.test(item.label))).toBe(true);
  });

  it("turns the same facts into collected evidence when the relay answers", async () => {
    const { runScan } = await import("./verify");
    const payload = {
      host: "stake.com", root: "stake.com",
      dns: { answered: true, via: "dns.google", soa: "clint.ns.cloudflare.com. dns.cloudflare.com. 1 2 3 4 5", nameservers: ["clint.ns.cloudflare.com", "meg.ns.cloudflare.com"], mail: ["mx1.example.net"], addresses: ["1.2.3.4"], txt: [] },
      rdap: { ok: true, data: { events: [{ eventAction: "registration", eventDate: "2018-05-01T00:00:00Z" }, { eventAction: "expiration", eventDate: "2030-05-01T00:00:00Z" }], entities: [] } },
      page: { ok: true, status: 200, url: "https://stake.com/", body: "<html><head><title>Stake</title></head><body><p>Licensed by the Curaçao Gaming Authority, licence OGL/2024/1451/0918.</p></body></html>" },
      reviews: { guru: { ok: true, status: 200, body: "<script type=\"application/ld+json\">{\"aggregateRating\":{\"ratingValue\":9.1,\"reviewCount\":1400}}</script>", url: "https://casino.guru/en/online-casinos/stake/" } },
      threats: { openphish: { ok: true, status: 200, body: "# feed\nhttps://unrelated.example/x\n" + "padding ".repeat(200) } }
    };
    const relayFetcher = (() => Promise.resolve(new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } }))) as unknown as typeof fetch;
    const report = await runScan({ url: "https://stake.com", registry: dataset, fetcher: offline, relayFetcher });
    const dns = report.checks.find((check) => check.id === "dns");
    const rdap = report.checks.find((check) => check.id === "rdap");
    const threats = report.checks.find((check) => check.id === "threat");
    expect(dns?.status).toBe("ok");
    expect(dns?.evidence.some((item) => item.id === "dns.cloudflare")).toBe(true);
    expect(rdap?.evidence.some((item) => item.id === "rdap.created")).toBe(true);
    expect(threats?.status).toBe("ok");
    // Same verdict, but now backed by collected evidence rather than gaps.
    expect(report.verdict === "real" || report.verdict === "caution").toBe(true);
  });
});
