/**
 * Evidence checks. Everything here is *evidence*, not proof: each check emits
 * transparent findings that the scoring model weighs by source type.
 */
import {
  EMPTY_REGISTRY,
  buildIndex,
  evaluateStatus,
  findLicenceByNumber,
  GENERIC_DOMAIN_WORDS,
  findLicencesForBrand,
  findLicencesForDomain,
  findLicencesForEntity,
  findLookalikes,
  licenceDomainCoverage,
  normalizeHost,
  normalizeLicence,
  registrableDomain,
  regulatorTier,
  type LicenceRecord,
  type LicenceStatusKind,
  type RegistryDataset,
  type RegistryIndex
} from "./registry";
import { collectReputation, SCAM_WORDS, summariseReputation, type ReputationSummary, type ReviewSource } from "./reputation";
import { brandedGame, findStudio, gameTitle, isRouteWord, type SlotHint } from "./slots";

export type CheckState = "running" | "ok" | "warn" | "fail" | "info" | "error" | "skipped";
export type EvidenceSource = "registry" | "network" | "publisher" | "independent" | "structural";

export interface EvidenceItem {
  id: string;
  checkId: string;
  state: CheckState;
  label: string;
  detail: string;
  sourceUrl?: string;
  source: EvidenceSource;
  /** Fixed, auditable weight. Dangers are always negative. */
  weight: number;
  checkedAt: string;
}

export interface CheckResult {
  id: string;
  label: string;
  status: CheckState;
  evidence: EvidenceItem[];
  summary: string;
  source?: string;
}

export interface PagePublisherData {
  copyrightYears: number[];
  licenceMentions: Array<{ regulator: string; code: string; year: number; url?: string }>;
  brandHints: string[];
  advertisedBonus: boolean;
  internalLinksRatio?: number;
  blocked: boolean;
  method: "direct" | "reader" | "direct+reader" | "none";
  detail?: string;
  bytes?: number;
}

export interface CheckContext {
  url: string;
  hostname: string;
  root: string;
  now: number;
  registry: RegistryDataset;
  index: RegistryIndex;
  signal?: AbortSignal;
  fetcher: typeof fetch;
  cache: Map<string, unknown>;
  page?: PagePublisherData;
  /** Legal entity read from the scanned page, when the reader found one. */
  pageEntity?: string;
  /** How the page was read: direct HTML, a reader proxy, or both. */
  pageMethod?: "direct" | "reader" | "direct+reader" | "none";
  /** Page title, used in the "live page" evidence line. */
  pageTitle?: string;
  /** Pre-computed reputation result, so scans and tests share one network pass. */
  reputation?: ReputationSummary;
  /** Wayback Machine capture summary. */
  archive?: ArchiveSummary;
  /** Public threat/blocklist matches. */
  threat?: ThreatSummary;
  /** Public catalogue entry for this brand, when one exists. */
  catalog?: CatalogEntry;
  /**
   * Answers collected by the server-side relay before the scan started.
   * A browser cannot reach Cloudflare's DoH endpoint, RDAP, review platforms or
   * abuse feeds directly, so those checks read the relay's payload instead of
   * failing with a CORS error that looks like a missing signal.
   */
  relay?: RelayData;
  /** Slot/game shape parsed from the submitted URL. */
  slot?: SlotHint;
  /** HTML the relay already downloaded, reused instead of a second browser fetch. */
  relayPage?: { html: string; url?: string };
}

/**
 * Relay payload. Every section is optional: the scan must stay useful when the
 * relay is unreachable, and must never treat "relay down" as "nothing found".
 */
export interface RelayData {
  host?: string;
  root?: string;
  dns?: {
    answered?: boolean;
    nxdomain?: boolean;
    via?: string | null;
    soa?: string;
    nameservers?: string[];
    mail?: string[];
    addresses?: string[];
    txt?: string[];
    error?: string;
  };
  rdap?: {
    ok?: boolean;
    via?: string;
    data?: {
      ldhName?: string;
      events?: Array<{ eventAction?: string; eventDate?: string }>;
      nameservers?: Array<{ ldhName?: string }>;
      entities?: Array<{ vcardArray?: unknown[]; roles?: string[] }>;
      status?: string[];
    };
  };
  page?: { ok?: boolean; status?: number; url?: string; body?: string };
  reviews?: {
    guru?: { ok?: boolean; status?: number; body?: string; url?: string };
    trustpilot?: { ok?: boolean; status?: number; body?: string; url?: string };
    scamadviser?: { ok?: boolean; status?: number; body?: string; url?: string };
    news?: { ok?: boolean; status?: number; body?: string; url?: string };
  };
  threats?: {
    openphish?: { ok?: boolean; status?: number; body?: string };
    urlhaus?: { ok?: boolean; status?: number; body?: string };
    spamhaus?: { ok?: boolean; status?: number; body?: string };
  };
  error?: string;
}

export interface ArchiveSummary {
  available: boolean;
  firstCapture?: string;
  latestCapture?: string;
  captures?: number;
  error?: string;
}

export interface CatalogEntry {
  slug: string;
  name: string;
  url: string;
  /** 0-100 scale, the portal's own rating where it exists, else the crowd rating. */
  rating?: number;
  portalRating?: number;
  userRating?: number;
  reviews?: number;
  /** The licence the review page mentions ("Кюрасао", "Анжуана"). A claim by the catalogue, not a register hit. */
  licenceHint?: string | null;
  /** Latin spellings of the brand name, so Cyrillic-named entries can match a domain. */
  aliases?: string[];
  bonusHint?: string;
  licensedBy?: string | null;
  licenceNumber?: string;
  country?: string;
}

export interface CatalogDataset {
  generatedAt?: string;
  source?: string;
  entries: CatalogEntry[];
}

export interface ThreatSummary {
  checked: number;
  listed: Array<{ list: string; detail: string; url: string; weight: number }>;
  error?: string;
}

export const now = () => new Date().toISOString();

export function structuralEvidence(id: string, label: string, detail: string, weight: number, checkId = "structure"): EvidenceItem {
  return { id, checkId, state: weight < 0 ? "warn" : "info", label, detail, source: "structural", weight, checkedAt: now() };
}

/* ------------------------------------------------------------------ */
/* 1. Regulator registry coverage and exact-domain licence matching    */
/* ------------------------------------------------------------------ */

// Countries whose gambling-law copy is informational only: they run a federal/fragmented
// regime rather than one national online-gambling regulator, so the text is not scored.
const SKIP_COUNTRIES = new Set(["US", "AU", "NZ"]);
const COUNTRY_NAMES: Record<string, string> = {
  GB: "the United Kingdom", SE: "Sweden", MT: "Malta", NL: "the Netherlands", DE: "Germany",
  CW: "Curaçao", GI: "Gibraltar", GG: "Alderney", IM: "the Isle of Man", IE: "Ireland", DK: "Denmark",
  ES: "Spain", IT: "Italy", PT: "Portugal", RO: "Romania", GR: "Greece", BR: "Brazil",
  BG: "Bulgaria", CA: "Canada", EE: "Estonia", LV: "Latvia", LT: "Lithuania", CO: "Colombia",
  MX: "Mexico", AR: "Argentina", CL: "Chile", PE: "Peru", NG: "Nigeria", KE: "Kenya",
  ZA: "South Africa", IN: "India", JP: "Japan", KR: "South Korea", PH: "the Philippines",
  ON: "Ontario"
};

/** Market-viability scoring: a bare .com is not evidence of anything by itself. */
export function checkStructure(context: CheckContext): CheckResult {
  const evidence: EvidenceItem[] = [];
  const label = "Domain and URL structure";
  const root = context.root;
  let score = 0;
  if (root.endsWith(".bet.br")) { score -= 80; evidence.push(structuralEvidence("structure.betbr", "Brazilian betting domain", "The .bet.br namespace belonged to federally authorised operators until Brazil's 2026 fixed-odds ban. A live .bet.br site after the ban is a warning sign, not a licence.", -80)); }
  if ((root.match(/\./g) ?? []).length > 2) { score -= 6; evidence.push(structuralEvidence("structure.subdomain", "Deeply nested hostname", "The submitted hostname has multiple subdomains. Only the registrable domain can be matched against most registers.", -6)); }
  if (/[0-9]/.test(root.split(".")[0]) && !/^[a-z0-9-]+\.[a-z]{2,}$/.test(root)) { score -= 4; }
  const lookalikes = findLookalikes(context.hostname, context.index);
  if (lookalikes.length && !findLicencesForDomain(context.index, root).some((licence) => licenceDomainCoverage(licence, root, context.hostname) === "exact")) {
    const top = lookalikes[0];
    const weight = top.reason === "brand-combination" ? -22 : top.reason === "homoglyph" ? -26 : -20;
    score += weight;
    evidence.push({
      id: "structure.lookalike", checkId: "structure", state: "warn", source: "structural", weight, checkedAt: now(),
      label: "Hostname imitates a licensed brand",
      detail: `${root} resembles ${top.licensedDomain}, which appears in an official register${top.reason === "homoglyph" ? " (character-substitution pattern)" : top.reason === "brand-combination" ? " (brand name embedded in another domain)" : " (edit-distance pattern)"}. Imitation is a warning signal, not proof of impersonation.`
    });
  }
  const suspicious = /(?:^|\.)(?:top|xyz|cfd|sbs|cyou|rest|click|buzz|monster|quest|loan|work|zip|mov)$/.test(root);
  // TLD alone is a very weak signal; never treated as fraud.
  if (suspicious) {
    score -= 2;
    evidence.push(structuralEvidence("structure.tld", "High-abuse TLD", "This top-level domain has above-average abuse reports. TLD choice alone is a weak signal and is capped at low weight.", -2));
  }
  const status: CheckState = score <= -20 ? "warn" : "info";
  return { id: "structure", label, status, evidence, summary: evidence.length ? "Structural risk patterns were found in the hostname." : "No structural risk patterns in the hostname." };
}

export function checkLicence(context: CheckContext): CheckResult {
  const evidence: EvidenceItem[] = [];
  const label = "Licence against regulator registries";
  const domainMatches = findLicencesForDomain(context.index, context.root);
  const matches = domainMatches.filter((licence) => licenceDomainCoverage(licence, context.root, context.hostname) !== "none");
  // Secondary association: the operator's legal entity (read from the page) or the brand in
  // the domain itself appears in a register row. These records are strong supporting
  // evidence but never produce the same weight as an exact approved-domain match.
  const domainIds = new Set(matches.map((licence) => licence.id));
  const brandToken = context.root.split(".")[0];
  const brandEligible = brandToken.length >= 4 && !GENERIC_DOMAIN_WORDS.has(brandToken);
  const secondary = [
    ...(brandEligible ? findLicencesForBrand(context.index, brandToken) : []),
    ...(context.pageEntity ? findLicencesForEntity(context.index, context.pageEntity) : [])
  ].filter((licence, position, all) => !domainIds.has(licence.id) && all.findIndex((item) => item.id === licence.id) === position).slice(0, 4);
  const tiers = new Set<"tier1" | "tier2">();
  let positive = 0;
  let danger = false;
  // Cross-jurisdiction records for the same operator are supporting evidence; lead with the
  // strongest (exact domain, then active) and cap the listing so the report stays readable.
  const ordered = [...matches].sort((a, b) => {
    const rank = (licence: typeof a) =>
      (licenceDomainCoverage(licence, context.root, context.hostname) === "exact" ? 2 : 0) +
      (evaluateStatus(licence, context.now).kind === "active" ? 1 : 0);
    return rank(b) - rank(a);
  });
  for (const licence of ordered.slice(0, 6)) {
    const coverage = licenceDomainCoverage(licence, context.root, context.hostname);
    const evaluated = evaluateStatus(licence, context.now);
    const tier = regulatorTier(licence.regulator);
    tiers.add(tier === 1 ? "tier1" : "tier2");
    const source = licence.sourceUrl;
    const licenceRef = licence.licenceNumber ? ` licence ${licence.licenceNumber}` : "";
    const domainText = coverage === "exact" ? context.hostname : `${context.root} (listed domain: ${licence.domains.join(", ")})`;
    if (evaluated.kind === "expired" && (licence.status === "conditional" || licence.statusDetail)) {
      // Assessment-in-progress records: the regulator has the exact domain on file but has
      // not published a final status. Keep the association, drop the certainty.
      evidence.push({
        id: `licence.${licence.id}`, checkId: "licence", state: "ok", source: "registry", weight: tier === 1 ? 30 : 26, sourceUrl: source, checkedAt: now(),
        label: `Licence on file, assessment status: ${licence.regulator}`,
        detail: `${licence.licensee}${licenceRef} is listed by ${licence.regulatorName} for ${domainText}. The register shows “${licence.statusDetail ?? "assessment in progress"}”${licence.expires ? ` with a stated expiry of ${licence.expires}` : ""}, so the licence is on file but not published as a final unconditional grant.`
      });
      positive += tier === 1 ? 30 : 26;
      continue;
    }
    // Independent of the status: the regulator publicly names this legal entity as the
    // licence holder for this exact domain. That is third-party evidence the operator
    // exists and is known to a regulator, so it counts as supporting weight.
    if (evaluated.kind !== "adverse") {
      evidence.push({
        id: `licence.${licence.id}.witness`, checkId: "licence", state: "info", source: "registry", weight: 22, sourceUrl: source, checkedAt: now(),
        label: "Established operator record",
        detail: `${licence.licensee} is publicly named by ${licence.regulatorName} as the licence holder for ${context.root}, independently of the operator's own marketing.`
      });
      positive += 22;
    }
    if (evaluated.kind === "adverse") {
      danger = true;
      evidence.push({
        id: `licence.${licence.id}`, checkId: "licence", state: "fail", source: "registry", weight: -60, sourceUrl: source, checkedAt: now(),
        label: `Licence marked adverse: ${licence.regulator}`,
        detail: `${licence.licensee}${licenceRef} is listed by ${licence.regulatorName} with a revoked, suspended or not-extended status${licence.statusDetail ? ` (${licence.statusDetail})` : ""}. ${domainText} still resolves to this operator.`
      });
    } else if (evaluated.kind === "expired") {
      evidence.push({
        id: `licence.${licence.id}`, checkId: "licence", state: "warn", source: "registry", weight: -20, sourceUrl: source, checkedAt: now(),
        label: `Licence past its register date: ${licence.regulator}`,
        detail: `${licence.licensee}${licenceRef} shows an expiry of ${licence.expires ?? "an unknown date"} in the ${licence.regulatorName} records. Registers can lag behind renewals — confirm on the primary source.`
      });
    } else if (evaluated.kind === "conditional") {
      evidence.push({
        id: `licence.${licence.id}`, checkId: "licence", state: "ok", source: "registry", weight: tier === 1 ? 34 : 30, sourceUrl: source, checkedAt: now(),
        label: `Licence on file, assessment status: ${licence.regulator}`,
        detail: `${licence.licensee}${licenceRef} is listed by ${licence.regulatorName} for ${domainText}. The register does not show a final unconditional grant${licence.statusDetail ? `: ${licence.statusDetail}` : ""}.`
      });
      positive += tier === 1 ? 34 : 30;
    } else if (evaluated.kind === "active") {
      evidence.push({
        id: `licence.${licence.id}`, checkId: "licence", state: "ok", source: "registry", weight: tier === 1 ? 52 : 40, sourceUrl: source, checkedAt: now(),
        label: `Active licence, exact domain: ${licence.regulator}`,
        detail: `${licence.licensee}${licenceRef}${licence.licenceType ? ` (${licence.licenceType})` : ""} is listed with an active status by ${licence.regulatorName} for ${domainText}.`
      });
      positive += tier === 1 ? 52 : 40;
    } else {
      evidence.push({
        id: `licence.${licence.id}`, checkId: "licence", state: "info", source: "registry", weight: 6, sourceUrl: source, checkedAt: now(),
        label: `Licence record found, status unconfirmed: ${licence.regulator}`,
        detail: `${licence.licensee}${licenceRef} matches ${domainText}, but the snapshot did not capture an unambiguous status. The exact domain association is the useful part here.`
      });
      positive += 6;
    }
  }
  for (const licence of secondary) {
    const evaluated = evaluateStatus(licence, context.now);
    if (evaluated.kind === "adverse") continue;
    const tier = regulatorTier(licence.regulator);
    const active = evaluated.kind === "active";
    const viaEntity = Boolean(context.pageEntity) && findLicencesForEntity(context.index, context.pageEntity!).some((item) => item.id === licence.id);
    const which = viaEntity ? "the legal entity named on the page" : `the “${brandToken}” brand in ${context.root}`;
    evidence.push({
      id: `licence.${licence.id}.brand`, checkId: "licence", state: "ok", source: "registry",
      weight: active ? (tier === 1 ? 30 : 24) : 14, sourceUrl: licence.sourceUrl, checkedAt: now(),
      label: `Operator licence found via ${viaEntity ? "legal entity" : "brand name"}: ${licence.regulator}`,
      detail: `${licence.licensee}${licence.licenceNumber ? ` (licence ${licence.licenceNumber})` : ""} is licensed by ${licence.regulatorName} and matches ${which}. The register does not publish an approved-domain list for this record, so the association is name-level rather than domain-level.`
    });
    positive += Math.round((active ? (tier === 1 ? 30 : 24) : 14) * 0.6);
    tiers.add(tier === 1 ? "tier1" : "tier2");
  }
  if ((matches.length + secondary.length) > 1 && tiers.size > 1) {
    evidence.push({
      id: "licence.multi", checkId: "licence", state: "info", source: "registry", weight: 6, checkedAt: now(),
      label: "Licensed in more than one jurisdiction",
      detail: `The brand appears in ${matches.length + secondary.length} regulator records across ${tiers.size} jurisdiction tiers. Regulators may show different statuses for the same group; the linked records are the primary source.`
    });
  }
  const expiry = matches
    .map((licence) => Date.parse(licence.expires ?? ""))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b)[0];
  if (positive > 0 && Number.isFinite(expiry)) {
    const days = Math.round((expiry - context.now) / 86_400_000);
    if (days >= 0 && days <= 45) {
      evidence.push({
        id: "licence.expiry", checkId: "licence", state: "info", source: "registry", weight: -2, checkedAt: now(),
        label: "Licence renewal window",
        detail: `The earliest register expiry for this domain is ${new Date(expiry).toISOString().slice(0, 10)} (${days} day${days === 1 ? "" : "s"}). Registers often renew without interruption; re-check before acting.`
      });
    }
  }
  if (!matches.length && !secondary.length) {
    const indexed = context.registry.regulators.filter((regulator) => regulator.status === "synced" || regulator.status === "partial");
    evidence.push({
      id: "licence.none", checkId: "licence", state: "info", source: "registry", weight: 0, checkedAt: now(),
      label: "No exact-domain licence match in loaded registers",
      detail: `The loaded snapshot covers ${indexed.length} regulator register${indexed.length === 1 ? "" : "s"} (${indexed.map((regulator) => regulator.code).join(", ") || "none"}). Missing from those registers is not proof that a casino is unlicensed — many licensed operators serve markets whose registers are not published in machine-readable form.`
    });
  }
  return {
    id: "licence", label, status: danger ? "fail" : positive > 0 ? "ok" : "info", evidence,
    summary: matches.length
      ? `${matches.length} register record${matches.length === 1 ? "" : "s"} match the domain${secondary.length ? `, plus ${secondary.length} name-level match${secondary.length === 1 ? "" : "es"}` : ""}.`
      : secondary.length
        ? `${secondary.length} name-level licence match${secondary.length === 1 ? "" : "es"}; no approved-domain record.`
        : "No exact-domain record in the loaded registers."
  };
}

/* ------------------------------------------------------------------ */
/* 2. Claimed identity cross-checks (licence number, legal entity)     */
/* ------------------------------------------------------------------ */

/**
 * Jurisdictions that publish no machine-readable licensee register. Recognising
 * their number format lets the claim check say "cannot be verified here" instead
 * of implying the number is invented.
 */
const KNOWN_UNSYNCED_REGULATORS: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /\b(?:8048|365\/JAZ|JAZ)\b/i, label: "Curaçao eGaming (pre-2024 sub-licences)" },
  { pattern: /\bALSI-|Anjouan|\bALSI\b/i, label: "Anjouan" },
  { pattern: /\b(?:CR|Costa Rica)\s*-?\s*\d{4,}/i, label: "Costa Rica" },
  { pattern: /\bSBP\b|Panama/i, label: "Panama" },
  { pattern: /\bN[Vv]?G-?20\d\d|Seychelles/i, label: "Seychelles" },
  { pattern: /\bKO\/|Kyrgyz/i, label: "Kyrgyzstan" }
];

export function checkClaimedLicenceNumber(url: string, context: CheckContext, claimed?: string): CheckResult {
  const evidence: EvidenceItem[] = [];
  const number = (claimed ?? "").trim();
  if (number.length < 4) return { id: "claim", label: "Claimed licence number", status: "skipped", evidence, summary: "No licence number was found on the page." };
  const hits = findLicenceByNumber(context.index, number);
  if (!hits.length) {
    // A number we cannot see is not a number that is wrong. Anjouan, Costa Rica,
    // Panama, Curacao sub-licences and every nascent regime publish no register this
    // project syncs, so a legitimate operator would be punished for our blind spot.
    const regulatorNamed = KNOWN_UNSYNCED_REGULATORS.find((entry) => entry.pattern.test(number));
    evidence.push({
      id: "claim.number",
      checkId: "claim",
      state: "info",
      source: "registry",
      weight: 0,
      checkedAt: now(),
      label: regulatorNamed ? `Licence number in a register we do not sync (${regulatorNamed.label})` : "Licence number not published in a synced register",
      detail: regulatorNamed
        ? `The page states “${number}”, which follows the ${regulatorNamed.label} format. ${regulatorNamed.label} does not publish a machine-readable licensee register, so this cannot be confirmed or denied here — it is neither evidence for nor against the operator.`
        : `The page states “${number}”. It appears in none of the registers this project syncs, which cover 7 regulators but not every jurisdiction. An unmatched number is not evidence of a fake licence, so it carries no penalty.`
    });
    return { id: "claim", label: "Claimed licence number", status: "info", evidence, summary: "Licence number could not be confirmed against a synced register." };
  }
  const domainLicences = findLicencesForDomain(context.index, context.root);
  for (const licence of hits.slice(0, 3)) {
    if (domainLicences.some((item) => item.id === licence.id)) {
      evidence.push({ id: `claim.${licence.id}`, checkId: "claim", state: "ok", source: "registry", weight: 10, sourceUrl: licence.sourceUrl, checkedAt: now(), label: "Claimed licence number matches the domain's register record", detail: `${licence.regulatorName} lists ${licence.licenceNumber} for ${licence.licensee} and ${licence.domains.join(", ") || "this domain"}.` });
    } else {
      evidence.push({ id: `claim.other.${licence.id}`, checkId: "claim", state: "warn", source: "registry", weight: -18, sourceUrl: licence.sourceUrl, checkedAt: now(), label: "Licence number belongs to a different domain", detail: `The number ${number} is real, but ${licence.regulatorName} lists it for ${licence.licensee} with domains ${licence.domains.join(", ") || "(none published)"}. ${context.root} is not among them.` });
    }
  }
  const status = evidence.some((item) => item.state === "ok") ? "ok" : "warn";
  return { id: "claim", label: "Claimed licence number", status, evidence, summary: status === "ok" ? "The licence number on the page is confirmed against a register." : "The claimed licence number does not line up with this domain." };
}

export function checkClaimedEntity(context: CheckContext, entity?: string): CheckResult {
  const evidence: EvidenceItem[] = [];
  const value = (entity ?? "").trim();
  if (value.length < 5) return { id: "entity", label: "Claimed legal entity", status: "skipped", evidence, summary: "No legal entity found on the page." };
  const hits = findLicencesForEntity(context.index, value);
  if (!hits.length) {
    return { id: "entity", label: "Claimed legal entity", status: "info", evidence: [structuralEvidence("entity.none", "Legal entity not matched automatically", `“${value}” was not matched to a loaded register record. Entity matching needs the exact registered company name; this is not a failure.`, 0, "entity")], summary: "Legal entity could not be matched." };
  }
  const domainLicences = findLicencesForDomain(context.index, context.root);
  const licenceNumbers = new Set(domainLicences.map((licence) => licence.licenceNumber));
  const sameEntity = hits.find((licence) => domainLicences.some((item) => item.id === licence.id) || licenceNumbers.has(licence.licenceNumber));
  if (sameEntity) {
    evidence.push({ id: "entity.match", checkId: "entity", state: "ok", source: "registry", weight: 12, sourceUrl: sameEntity.sourceUrl, checkedAt: now(), label: "Legal entity matches the register record", detail: `${sameEntity.regulatorName} lists ${value} against ${sameEntity.licenceNumber} for ${sameEntity.domains.join(", ") || "this domain"}.` });
    return { id: "entity", label: "Claimed legal entity", status: "ok", evidence, summary: "The entity on the page matches the register." };
  }
  const other = hits[0];
  evidence.push({ id: "entity.other", checkId: "entity", state: "warn", source: "registry", weight: -22, sourceUrl: other.sourceUrl, checkedAt: now(), label: "Legal entity is licensed for other domains", detail: `${value} is in the register (${other.regulatorName}, licence ${other.licenceNumber}), but its listed domains are ${other.domains.join(", ") || "(none)"} — not ${context.root}. A licence for one domain does not cover another domain.` });
  return { id: "entity", label: "Claimed legal entity", status: "warn", evidence, summary: "The entity is licensed, but not for this domain." };
}

/* ------------------------------------------------------------------ */
/* 3. Regulator warning / enforcement lists                           */
/* ------------------------------------------------------------------ */

export function checkWarnings(context: CheckContext): CheckResult {
  const evidence: EvidenceItem[] = [];
  const matchedLicences = findLicencesForDomain(context.index, context.root);
  // Licence identifiers are compared after stripping punctuation only. Host
  // normalisation must never be applied here: it truncates at the first slash.
  const warningLicenceKeys = new Set(
    matchedLicences.map((licence) => normalizeLicence(licence.licenceNumber ?? "")).filter((key) => key.length >= 6)
  );
  const warnings = context.registry.warnings.filter((warning) => {
    if (warning.domain) {
      const domain = normalizeHost(warning.domain);
      return domain === context.hostname || domain === context.root || context.hostname.endsWith(`.${domain}`);
    }
    if (warning.licenceNumber) {
      const key = normalizeLicence(warning.licenceNumber);
      if (key.length < 6) return false;
      return warningLicenceKeys.has(key);
    }
    return false;
  });
  for (const warning of warnings.slice(0, 4)) {
    evidence.push({ id: `warning.${warning.domain}.${warning.regulator}`, checkId: "warnings", state: "fail", source: "registry", weight: -100, sourceUrl: warning.sourceUrl, checkedAt: now(), label: `Listed by ${warning.regulatorName}`, detail: warning.reason });
  }
  return {
    id: "warnings", label: "Regulator warning lists", status: warnings.length ? "fail" : "info", evidence,
    summary: warnings.length ? `The domain appears on ${warnings.length} official warning record${warnings.length === 1 ? "" : "s"}.` : "No match on the loaded warning lists."
  };
}

/* ------------------------------------------------------------------ */
/* 4. Regulator coverage → verdict confidence                          */
/* ------------------------------------------------------------------ */

export function checkCoverage(context: CheckContext): CheckResult {
  const evidence: EvidenceItem[] = [];
  const tierOne = context.registry.regulators.filter((regulator) => regulator.status === "synced" && regulatorTier(regulator.code) === 1);
  const total = context.registry.regulators.filter((regulator) => regulator.status === "synced").reduce((sum, regulator) => sum + regulator.licenceCount, 0);
  evidence.push({
    id: "coverage.regulators", checkId: "coverage", state: "info", source: "registry", weight: 4, checkedAt: now(),
    label: "Register coverage",
    detail: `This scan checked ${total.toLocaleString("en")} licence records from ${context.registry.regulators.filter((regulator) => regulator.status === "synced").length} regulators (${context.registry.regulators.filter((regulator) => regulator.status === "synced").map((regulator) => regulator.code).join(", ")}). ${tierOne.length ? `${tierOne.length} of them are tier-one regulators with full public registers.` : ""}`
  });
  return { id: "coverage", label: "Register coverage", status: "info", evidence, summary: `${total.toLocaleString("en")} register records in scope.` };
}

/* ------------------------------------------------------------------ */
/* 5. DNS, RDAP, TLS, popularity (network checks)                     */
/* ------------------------------------------------------------------ */

const TIMEOUT = (milliseconds: number, parent?: AbortSignal) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("timeout")), milliseconds);
  parent?.addEventListener("abort", () => controller.abort(parent.reason), { once: true });
  return { signal: controller.signal, clear: () => clearTimeout(timer) };
};

export async function getJson<T>(context: CheckContext, url: string, timeout: number): Promise<T> {
  if (context.cache.has(url)) return context.cache.get(url) as T;
  const { signal, clear } = TIMEOUT(timeout, context.signal);
  try {
    const response = await context.fetcher(url, { headers: { Accept: "application/dns-json, application/json" }, signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = (await response.json()) as T;
    context.cache.set(url, data);
    return data;
  } finally { clear(); }
}

export async function checkDns(context: CheckContext): Promise<CheckResult> {
  const evidence: EvidenceItem[] = [];
  const label = "DNS health";
  const relayed = context.relay?.dns;

  // DNS needs no server: Google's JSON resolver is a public endpoint that sends
  // `Access-Control-Allow-Origin: *`, so the browser reads it directly. Cloudflare
  // is tried second because it sends the same header from most networks but
  // answers 400 to some GET forms. The relay, when present, is preferred only
  // because it costs one connection instead of six.
  const resolverUrls = (type: string) => [
    `https://dns.google/resolve?name=${encodeURIComponent(context.root)}&type=${type}`,
    `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(context.root)}&type=${type}&ct=application/dns-json`
  ];
  const query = async (type: string): Promise<Array<{ type: number; data: string }>> => {
    let lastError: unknown;
    for (const url of resolverUrls(type)) {
      try {
        const data = await getJson<{ Answer?: Array<{ type: number; data: string }> }>(context, url, 6000);
        return data.Answer ?? [];
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError ?? new Error("no DNS resolver answered");
  };

  try {
    let soa: string | undefined;
    let nameservers: string[] = [];
    let mail: string[] = [];
    let answered = false;
    let via = "direct";

    if (relayed && (relayed.answered || relayed.nameservers?.length || relayed.soa || relayed.nxdomain)) {
      soa = relayed.soa;
      nameservers = relayed.nameservers ?? [];
      mail = relayed.mail ?? [];
      answered = Boolean(relayed.answered);
      via = relayed.via ? `relay · ${relayed.via}` : "relay";
      if (relayed.nxdomain) {
        evidence.push({ id: "dns.nxdomain", checkId: "dns", state: "warn", source: "network", weight: -12, checkedAt: now(), label: "The domain does not resolve (NXDOMAIN)", detail: `${context.root} has no DNS record in the public resolvers${relayed.via ? ` (asked ${relayed.via})` : ""}. A name that does not resolve hosts no casino: it may be misspelled, not yet launched, or taken down. That is a dead end for the visitor, not evidence of fraud.` });
        return { id: "dns", label, status: "warn", evidence, summary: "The domain does not resolve." };
      }
    } else {
      // Ask Google first for a machine-readable status so NXDOMAIN is detectable
      // without a relay: status 3 is "no such name", and that is a real answer.
      const status = await getJson<{ Status?: number; Answer?: Array<{ type: number; data: string }> }>(
        context,
        `https://dns.google/resolve?name=${encodeURIComponent(context.root)}&type=SOA`,
        6000
      ).then((data) => Number(data.Status ?? 0)).catch(() => undefined);
      if (status === 3) {
        evidence.push({ id: "dns.nxdomain", checkId: "dns", state: "warn", source: "network", weight: -12, checkedAt: now(), label: "The domain does not resolve (NXDOMAIN)", detail: `${context.root} has no DNS record in the public resolvers (asked dns.google). A name that does not resolve hosts no casino: it may be misspelled, not yet launched, or taken down. That is a dead end for the visitor, not evidence of fraud.` });
        return { id: "dns", label, status: "warn", evidence, summary: "The domain does not resolve." };
      }
      const soaAnswer = await query("SOA");
      soa = soaAnswer.find((answer) => answer.type === 6)?.data;
      const nsAnswer = await query("NS");
      nameservers = nsAnswer.filter((answer) => answer.type === 2).map((answer) => answer.data.replace(/\.$/, ""));
      answered = Boolean(soa || nameservers.length);
    }

    const primary = (soa?.split(/\s+/)[0] ?? nameservers[0] ?? "").toLowerCase();
    if (nameservers.length) {
      const collapsed = new Set(nameservers.map((server) => server.split(".").slice(-2).join(".")));
      if (collapsed.size === 1) {
        evidence.push({ id: "dns.ns", checkId: "dns", state: "info", source: "network", weight: -2, checkedAt: now(), label: "Single nameserver provider", detail: `All nameservers point to one provider (${[...collapsed][0]}). Legitimate sites often use this; it only reduces resilience.` });
      } else {
        evidence.push({ id: "dns.ns", checkId: "dns", state: "info", source: "network", weight: 2, checkedAt: now(), label: "Nameservers", detail: `${nameservers.slice(0, 4).join(", ")} (read via ${via}).` });
      }
    }

    // Hosting and infrastructure the domain makes public. Some hosts are named
    // as risk by convention — a gambling brand served from a bulletproof or
    // censorship-circumvention host is not evidence of licensing, and DDoS-Guard
    // appears in abuse reports far more often than Cloudflare.
    if (primary) {
      if (/ddos-guard/.test(primary)) {
        evidence.push({ id: "dns.ddosguard", checkId: "dns", state: "warn", source: "network", weight: -8, checkedAt: now(), label: "Hosted behind DDoS-Guard", detail: "The domain resolves through DDoS-Guard, a “bulletproof” hosting/censorship-circumvention provider repeatedly named in abuse reports. Many legitimate sites also hide there when local access is blocked; treat it as context, not fraud." });
      } else if (/cloudflare/.test(primary)) {
        evidence.push({ id: "dns.cloudflare", checkId: "dns", state: "info", source: "network", weight: 0, checkedAt: now(), label: "Hosted behind Cloudflare", detail: "The domain resolves through Cloudflare. This is the largest CDN on the web — it says nothing about ownership or licensing either way." });
      }
    }

    const parked = /sedo|parkingcrew|bodis|dan\.com|hugedomains|afternic|domainmarket|park\.io|above\.com|uniregistry|namecheap\.parking/.test(primary);
    if (parked) evidence.push({ id: "dns.parked", checkId: "dns", state: "fail", source: "network", weight: -45, checkedAt: now(), label: "Domain parked for sale", detail: `The nameservers (${primary}) belong to a domain-parking or marketplace service. A parked domain is not a live casino.` });
    if (!nameservers.length && !soa && !answered) evidence.push({ id: "dns.empty", checkId: "dns", state: "warn", source: "network", weight: -10, checkedAt: now(), label: "No SOA/NS answer", detail: "The resolver returned no SOA or NS record. The domain may be inactive." });

    if (!mail.length && !relayed) {
      mail = (await query("MX").catch(() => []))
        .filter((answer) => answer.type === 15)
        .map((answer) => answer.data.toLowerCase());
    }
    if (mail.some((record) => /improvmx|forwardemail/.test(record))) {
      evidence.push({ id: "dns.mx.forward", checkId: "dns", state: "info", source: "network", weight: -1, checkedAt: now(), label: "Email is forwarded, not hosted", detail: "MX records point at forwarding services. This is common for landing pages and rare for licensed operators with support mailboxes." });
    } else if (mail.length) evidence.push({ id: "dns.mx", checkId: "dns", state: "info", source: "network", weight: 1, checkedAt: now(), label: "Mail exchanger configured", detail: mail.slice(0, 3).join(", ") });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const viaRelay = Boolean(relayed?.error || relayed);
    evidence.push({
      id: "dns.error", checkId: "dns",
      state: viaRelay ? "info" : "error",
      source: "network", weight: 0, checkedAt: now(),
      label: "DNS records unavailable",
      detail: viaRelay
        ? `Neither the relay nor the browser could query DNS for this host (${message || relayed?.error || "no answer"}). DNS is excluded from the score rather than counted as a problem.`
        : `The DNS-over-HTTPS resolver could not be reached (${message || "unknown error"}).`
    });
  }
  const fail = evidence.some((item) => item.state === "fail");
  const flagged = evidence.find((item) => item.state === "warn");
  return {
    id: "dns",
    label,
    status: fail ? "fail" : flagged ? "warn" : "ok",
    evidence,
    summary: fail
      ? "DNS records indicate a parked or placeholder domain."
      : flagged
        ? `DNS resolves, with one caveat: ${flagged.label.toLowerCase()}.`
        : "DNS records collected."
  };
}

/**
 * Registry endpoints that answer RDAP directly, without the redirect chain
 * `rdap.org` uses. IANA's bootstrap table has the full list; keeping the small
 * tld map here avoids a second round trip for the common cases, and any tld not
 * listed still falls back to `rdap.org`.
 */
const RDAP_ENDPOINTS: Record<string, string> = {
  com: "https://rdap.verisign.com/com/v1/domain/",
  net: "https://rdap.verisign.com/net/v1/domain/",
  org: "https://rdap.publicinterestregistry.org/rdap/domain/",
  io: "https://rdap.identitydigital.services/rdap/domain/",
  ai: "https://rdap.identitydigital.services/rdap/domain/",
  co: "https://rdap.registrypro.pro/rdap/domain/",
  xyz: "https://rdap.centralnic.com/xyz/domain/",
  bet: "https://rdap.centralnic.com/bet/domain/",
  casino: "https://rdap.centralnic.com/casino/domain/",
  app: "https://rdap.nic.google/domain/",
  dev: "https://rdap.nic.google/domain/"
};

interface RdapRecord {
  ldhName?: string;
  events?: Array<{ eventAction?: string; eventDate?: string }>;
  nameservers?: Array<{ ldhName?: string }>;
  entities?: Array<{ vcardArray?: unknown[]; roles?: string[] }>;
  status?: string[];
}

/**
 * Reads the registry's own record. Tries the tld's registry first so the scan
 * does not depend on a redirect-following proxy, then `rdap.org`, reporting the
 * first answer that parses.
 */
async function getRdap(context: CheckContext): Promise<RdapRecord> {
  const tld = context.root.split(".").pop()?.toLowerCase() ?? "";
  const direct = RDAP_ENDPOINTS[tld];
  const attempts = [
    ...(direct ? [{ url: `${direct}${encodeURIComponent(context.root)}`, label: "registry" }] : []),
    { url: `https://rdap.org/domain/${encodeURIComponent(context.root)}`, label: "rdap.org" }
  ];
  const failures: string[] = [];
  for (const attempt of attempts) {
    try {
      return await getJson<RdapRecord>(context, attempt.url, 10000);
    } catch (error) {
      failures.push(`${attempt.label}: ${error instanceof Error ? error.message : "no answer"}`);
    }
  }
  throw new Error(failures.join("; "));
}

export async function checkRdap(context: CheckContext): Promise<CheckResult> {
  const evidence: EvidenceItem[] = [];
  const label = "Domain registration (RDAP)";
  try {
    // Relay first, then the registry itself, then the public proxy. rdap.org
    // answers with an HTTP redirect chain that a browser cannot follow, and it
    // 403s some datacenter addresses; the registries it redirects to (Verisign
    // for .com/.net, IANA for everything else) answer the same JSON with
    // `Access-Control-Allow-Origin: *`.
    const data = (context.relay?.rdap?.ok && context.relay.rdap.data) ? context.relay.rdap.data : await getRdap(context);
    const events = data.events ?? [];
    const registration = events.find((event) => event.eventAction === "registration")?.eventDate;
    const expires = events.find((event) => event.eventAction === "expiration")?.eventDate;
    const updated = events.find((event) => event.eventAction === "last changed")?.eventDate;
    if (registration) {
      const ageDays = Math.round((context.now - Date.parse(registration)) / 86_400_000);
      const years = ageDays / 365.25;
      const young = ageDays < 90;
      const recent = ageDays < 400;
      const weight = young ? -12 : recent ? -4 : years >= 3 ? 4 : 2;
      evidence.push({
        id: "rdap.created", checkId: "rdap", state: young ? "warn" : "info", source: "network", weight, sourceUrl: `https://rdap.org/domain/${context.root}`, checkedAt: now(),
        label: young ? "Domain registered recently" : "Domain registration date",
        detail: `Registered ${registration.slice(0, 10)} (${ageDays.toLocaleString("en")} days ago). A new domain is a weak risk signal; established brands also launch new domains.`
      });
    }
    if (expires) {
      const days = Math.round((Date.parse(expires) - context.now) / 86_400_000);
      evidence.push({ id: "rdap.expires", checkId: "rdap", state: "info", source: "network", weight: 0, checkedAt: now(), label: "Registry expiry", detail: `Expires ${expires.slice(0, 10)} (${days} days). Paying multiple years in advance is slightly positive but not evidence of licensing.` });
    }
    if (updated) evidence.push({ id: "rdap.updated", checkId: "rdap", state: "info", source: "network", weight: 0, checkedAt: now(), label: "Last registry change", detail: updated.slice(0, 10) });
    const status = (data as { status?: string[] }).status ?? [];
    if (status.some((code) => /clienthold|serverhold|pendingDelete/i.test(code))) {
      evidence.push({ id: "rdap.hold", checkId: "rdap", state: "fail", source: "network", weight: -30, checkedAt: now(), label: "Domain on registry hold", detail: `Registry status: ${status.join(", ")}.` });
    }
    const registrar = (data.entities ?? []).find((entity) => entity.roles?.includes("registrar"));
    if (registrar?.vcardArray) {
      const values = JSON.stringify(registrar.vcardArray);
      if (/privacy|redacted|withheld/i.test(values)) {
        evidence.push({ id: "rdap.privacy", checkId: "rdap", state: "info", source: "network", weight: 0, checkedAt: now(), label: "Registrant details redacted", detail: "The registrant is hidden behind a privacy service. This is normal for many sites and does not prove bad intent." });
      }
    }
    if (!registration) evidence.push({ id: "rdap.none", checkId: "rdap", state: "info", source: "network", weight: 0, checkedAt: now(), label: "Registry answered without a registration date", detail: "The RDAP response parsed but did not include a registration event, which happens for a few ccTLD registries. Nothing is inferred from the gap." });
  } catch (error) {
    evidence.push({
      id: "rdap.error", checkId: "rdap", state: "info", source: "network", weight: 0, checkedAt: now(),
      label: "Registration data unavailable — not scored",
      detail: `Neither the relay nor the browser could read this domain's registration record (${error instanceof Error ? error.message : "RDAP did not answer"}). Registration age is excluded from the score rather than guessed.`
    });
  }
  const warn = evidence.some((item) => item.state === "warn" || item.state === "fail");
  return { id: "rdap", label, status: warn ? "warn" : "ok", evidence, summary: "Domain registration metadata collected." };
}

export async function checkTransport(context: CheckContext): Promise<CheckResult> {
  const evidence: EvidenceItem[] = [];
  const label = "Transport security";
  try {
    const response = await context.fetcher(`https://crt.sh/?q=${encodeURIComponent(context.root.split(".").slice(-2).join("."))}&output=json`, { signal: context.signal, headers: { Accept: "application/json" } }).catch(() => undefined);
    if (context.url.startsWith("https:")) evidence.push(structuralEvidence("tls.https", "HTTPS in use", "The submitted URL uses TLS. Encryption is not legitimacy — it is a baseline.", 2, "transport"));
    if (response?.ok) {
      const rows = await response.json().catch(() => []) as Array<{ name_value?: string; not_before?: string }>;
      const names = new Set(rows.flatMap((row) => String(row.name_value ?? "").split("\n")).map((name) => name.trim().toLowerCase()));
      const dates = rows.map((row) => Date.parse(row.not_before ?? "")).filter((value) => Number.isFinite(value));
      const first = dates.length ? Math.min(...dates) : Number.NaN;
      if (Number.isFinite(first)) {
        const ageDays = Math.round((context.now - first) / 86_400_000);
        evidence.push({
          id: "tls.history", checkId: "transport", state: "info", source: "network", weight: ageDays >= 730 ? 2 : 0, checkedAt: now(), sourceUrl: `https://crt.sh/?q=${context.root}`,
          label: "TLS certificate history", detail: `First certificate in the public CT logs was issued ${new Date(first).toISOString().slice(0, 10)} (${ageDays.toLocaleString("en")} days ago); ${names.size} hostname${names.size === 1 ? "" : "s"} covered.`
        });
      }
    }
  } catch { /* CT logs are a bonus signal; never fail the check because of them */ }
  return { id: "transport", label, status: "info", evidence, summary: "Transport and certificate context collected." };
}

export async function checkPopularity(context: CheckContext): Promise<CheckResult> {
  const evidence: EvidenceItem[] = [];
  const label = "Independent popularity data";
  try {
    const response = await context.fetcher(`https://tranco-list.eu/api/ranks/domain/${encodeURIComponent(context.root)}`, { signal: context.signal, headers: { Accept: "application/json" } });
    if (response.ok) {
      const data = await response.json() as { ranks?: Array<{ date: string; rank: number }> };
      const latest = data.ranks?.[0];
      if (latest?.rank) {
        const rank = latest.rank;
        const weight = rank <= 1_000 ? 8 : rank <= 10_000 ? 6 : rank <= 100_000 ? 3 : 0;
        evidence.push({
          id: "popularity.tranco", checkId: "popularity", state: "info", source: "independent", weight, sourceUrl: "https://tranco-list.eu/", checkedAt: now(),
          label: "Tranco popularity rank",
          detail: `Rank #${rank.toLocaleString("en")} of the top one million domains (Tranco list ${latest.date}). Aggregate traffic data is supporting context — scams can also buy traffic.`
        });
      } else {
        evidence.push({ id: "popularity.none", checkId: "popularity", state: "info", source: "independent", weight: 0, sourceUrl: "https://tranco-list.eu/", checkedAt: now(), label: "Not in the Tranco top one million", detail: "Absence from an aggregate popularity list is not evidence of fraud; many licensed local brands are outside it." });
      }
    }
  } catch (error) {
    evidence.push({ id: "popularity.error", checkId: "popularity", state: "error", source: "independent", weight: 0, checkedAt: now(), label: "Popularity data unavailable", detail: error instanceof Error ? error.message : "Tranco could not be reached." });
  }
  return { id: "popularity", label, status: "info", evidence, summary: "Aggregate popularity context collected." };
}

/* ------------------------------------------------------------------ */
/* 6. Independent third-party assessments                             */
/* ------------------------------------------------------------------ */

/** Legend of independent review sites shown as source links, not as a score. */
export const REVIEW_HINTS: Array<{ domain: string; name: string }> = [
  { domain: "casino.guru", name: "Casino Guru" },
  { domain: "askgamblers.com", name: "AskGamblers" },
  { domain: "trustpilot.com", name: "Trustpilot" },
  { domain: "casinomeister.com", name: "CasinoMeister" },
  { domain: "lcb.org", name: "LCB" },
  { domain: "wizardofodds.com", name: "Wizard of Odds" },
  { domain: "reddit.com", name: "Reddit" },
  { domain: "casino.org", name: "Casino.org" },
  { domain: "scamadviser.com", name: "ScamAdviser" }
];

/**
 * Independent reviews and public sentiment.
 *
 * Real review and news endpoints are queried directly (no reader proxy), and the
 * result is scored by *what the reviews say*: a strong published rating plus
 * positive coverage lifts the score, documented withdrawal complaints and scam
 * headlines pull it down. Sources that cannot be reached contribute nothing —
 * an unavailable review site never lowers the score and never blocks a verdict.
 */
export async function checkReputation(context: CheckContext): Promise<CheckResult> {
  const evidence: EvidenceItem[] = [];
  const label = "Independent reviews & public sentiment";
  const brand = context.root.split(".")[0];
  let summary: ReputationSummary;
  try {
    summary = context.reputation ?? await collectReputation(context.fetcher, context.root, context.signal);
  } catch (error) {
    return {
      id: "reputation",
      label,
      status: "skipped",
      evidence: [structuralEvidence("reputation.unavailable", "Review sources unavailable", "Review and news endpoints could not be reached from this network. No sentiment was inferred either way.", 0, "independent")],
      summary: "Review endpoints unreachable — not scored."
    };
  }

  const reviewsUrl = summary.sources.find((source) => source.listingUrl)?.listingUrl;

  if (summary.allFailed) {
    // Failing to reach review sites tells us nothing about the operator. Say so
    // plainly instead of leaving a dead "SKIP" row that looks like a red flag.
    return {
      id: "reputation",
      label,
      status: "info",
      evidence: [structuralEvidence(
        "reputation.offline",
        "Review sources unreachable — excluded from scoring",
        `Casino Guru, ScamAdviser and news search could not be reached from this network (${summary.sources.map((source) => source.name).join(", ")}). This says nothing about the operator: an unreachable source is removed from the score rather than counted as missing coverage.`,
        0,
        "independent"
      )],
      summary: "Review sources unreachable — not counted."
    };
  }

  // Published ratings.
  for (const source of summary.sources.filter((item) => item.ok && item.rating !== undefined)) {
    const rating = source.rating as number;
    // A low published rating is adverse evidence in its own right, and a very low
    // one ("Trustpilot TrustScore 1.4/5", "ScamAdviser 12%") is what players read
    // as *scam*. It has to outweigh the volume points the same source produces,
    // otherwise 214 angry reviews end up in the "what lifted the score" column.
    const weight = rating >= 80 ? 12 : rating >= 70 ? 9 : rating >= 55 ? 4 : rating >= 45 ? 0 : rating >= 30 ? -14 : -26;
    evidence.push({
      id: `review.${source.id}`,
      checkId: "reputation",
      state: weight < 0 ? "warn" : "ok",
      source: "independent",
      weight,
      sourceUrl: source.url,
      checkedAt: now(),
      label: `${source.name} published rating ${rating}/100`,
      detail: `Independent reviewers publish a ${rating}/100 rating for ${brand}${source.reviewCount ? ` across ${source.reviewCount.toLocaleString("en")} player reviews` : ""}${source.complaints ? `, with ${source.complaints} documented complaint${source.complaints === 1 ? "" : "s"}` : ""}. Review platforms can be gamed, so this is supporting evidence, not a licence check.`
    });
  }

  // Documented complaints.
  if (summary.negative > 0) {
    const weight = summary.negative >= 3 ? -22 : summary.negative === 2 ? -14 : -8;
    evidence.push({
      id: "review.negative",
      checkId: "reputation",
      state: summary.negative >= 2 ? "warn" : "info",
      source: "independent",
      weight,
      sourceUrl: reviewsUrl,
      checkedAt: now(),
      label: `Negative review themes (${summary.negative})`,
      detail: `Review and news sources document: ${summary.negativeThemes.join("; ")}. Some complaints exist for every large operator, so this is weighted below regulator records.`
    });
  }

  // Positive coverage.
  if (summary.positive > 0 && summary.negative === 0) {
    evidence.push({
      id: "review.positive",
      checkId: "reputation",
      state: "ok",
      source: "independent",
      weight: Math.min(10, 4 + summary.positive * 2),
      sourceUrl: reviewsUrl,
      checkedAt: now(),
      label: `Positive independent coverage (${summary.positive})`,
      detail: `Review sources report ${summary.positiveThemes.join("; ")}. Praise is easy to manufacture at scale, so it is supporting evidence only.`
    });
  }

  // Coverage footprint: real operators show up in review indexes.
  // Review *volume* is only a positive when the reviews are not uniformly bad:
  // 214 complaints is a warning, not a track record.
  const ratingsSeen = summary.sources.map((source) => source.rating).filter((value): value is number => Number.isFinite(value));
  const meanRating = ratingsSeen.length ? ratingsSeen.reduce((sum, value) => sum + value, 0) / ratingsSeen.length : undefined;
  if (summary.reviewsFound >= 100 && !(meanRating !== undefined && meanRating < 40)) {
    evidence.push({
      id: "review.volume",
      checkId: "reputation",
      state: "ok",
      source: "independent",
      weight: summary.reviewsFound >= 1000 ? 8 : 5,
      sourceUrl: reviewsUrl,
      checkedAt: now(),
      label: `${summary.reviewsFound.toLocaleString("en")} player reviews indexed`,
      detail: "A long, public review trail is hard to fake and indicates an operator with real customers. Volume alone does not prove fair dealing."
    });
  } else if (summary.reviewsFound >= 100) {
    evidence.push({
      id: "review.volume.bad",
      checkId: "reputation",
      state: "warn",
      source: "independent",
      weight: -6,
      checkedAt: now(),
      label: `${summary.reviewsFound.toLocaleString("en")} player reviews, mostly negative`,
      detail: `The review volume is real (${summary.reviewsFound.toLocaleString("en")} reviews), but the published scores average ${Math.round(meanRating ?? 0)}/100. Volume plus poor scores is the profile players normally describe as a scam, and it is not a track record that lifts a score.`
    });
  } else if (summary.reviewsFound > 0) {
    evidence.push({
      id: "review.small",
      checkId: "reputation",
      state: "info",
      source: "independent",
      weight: 1,
      sourceUrl: reviewsUrl,
      checkedAt: now(),
      label: `${summary.reviewsFound.toLocaleString("en")} player reviews indexed`,
      detail: "Only a small number of independent reviews are indexed. That is normal for a new or niche brand and is not evidence of fraud."
    });
  }

  // News coverage.
  for (const source of summary.sources.filter((item) => item.ok && item.headlines?.length)) {
    const headlines = source.headlines ?? [];
    const relevant = headlines.filter((headline) => new RegExp(brand, "i").test(headline));
    if (relevant.length) {
      const scammy = relevant.filter((headline) => SCAM_WORDS.test(headline));
      evidence.push({
        id: `review.news.${source.id}`,
        checkId: "reputation",
        state: scammy.length ? "warn" : "info",
        source: "independent",
        weight: scammy.length ? -12 : 3,
        sourceUrl: source.url,
        checkedAt: now(),
        label: scammy.length ? "Negative press mentions" : "Press coverage found",
        detail: `${relevant.length} recent news item${relevant.length === 1 ? "" : "s"} mention the brand${scammy.length ? `, including: ${scammy.slice(0, 2).join(" | ")}`.replace("|", "—") : ""}.`
      });
    }
  }

  // Explicit scam warning from a domain-specific headline.
  if (summary.scamWarning) {
    evidence.push({
      id: "review.scamwarning",
      checkId: "reputation",
      state: "fail",
      source: "independent",
      weight: -35,
      sourceUrl: reviewsUrl,
      checkedAt: now(),
      label: "Scam warning naming this domain",
      detail: "A news or review source explicitly names this domain alongside scam, fraud or blacklist wording. Treat as a strong negative signal and verify on the primary source."
    });
  }

  // Nothing found at all: neutral, and explicitly not scored.
  if (!evidence.some((item) => item.weight !== 0)) {
    evidence.push({
      ...structuralEvidence(
        "review.none",
        "No indexed reviews or complaints",
        "Casino Guru, ScamAdviser and news search answered but publish nothing about this brand. A missing review footprint is common for new or local operators and is not evidence of fraud, so it is not scored.",
        0,
        "independent"
      )
    });
  }

  const failed = summary.sources.filter((source) => !source.ok);
  return {
    id: "reputation",
    label,
    status: evidence.some((item) => item.state === "fail") ? "fail" : evidence.some((item) => item.state === "warn") ? "warn" : "ok",
    evidence,
    summary: summary.reviewsFound
      ? `${summary.reviewsFound.toLocaleString("en")} reviews indexed · ${summary.negative ? `${summary.negative} negative theme${summary.negative === 1 ? "" : "s"}` : "no negative themes"}${failed.length ? ` · ${failed.length} source${failed.length === 1 ? "" : "s"} unavailable` : ""}.`
      : `Checked ${summary.sources.filter((item) => item.ok).length} review source${summary.sources.filter((item) => item.ok).length === 1 ? "" : "s"}; no coverage indexed yet.`
  };
}

/* ------------------------------------------------------------------ */
/* 7. Publisher claim consistency                                     */
/* ------------------------------------------------------------------ */

export function checkPublisherClaims(context: CheckContext): CheckResult {
  const evidence: EvidenceItem[] = [];
  const label = "Publisher claims on the page";
  const page = context.page;
  if (!page || page.method === "none") {
    return { id: "publisher", label, status: "skipped", evidence, summary: "The page could not be read." };
  }
  if (page.blocked) {
    return { id: "publisher", label, status: "skipped", evidence: [structuralEvidence("publisher.blocked", "Page reading blocked", "The site refused automated requests. Blocks are common for licensed operators too and are not scored as risk.", 0, "publisher")], summary: "Page reading was blocked." };
  }
  const licenceMentions = page.licenceMentions ?? [];
  const mentionsRegulator = licenceMentions.some((mention) => /mga|malta|curaçao|curacao|ukgc|gambling commission|spelinspektionen|kansspelautoriteit|glücksspiel|gibraltar|isle of man|anjouan|kahnawake/i.test(mention.regulator));

  // The domain answered with a real casino page. Even a client-rendered shell counts:
  // the operator is serving content at this address, which separates a working casino
  // from a dead or parked domain.
  if (context.pageMethod && context.pageMethod !== "none") {
    const shellNote = page.method === "direct+reader" || page.method === "reader"
      ? " The page is client-rendered, so the static HTML is thin and the rendered text was read through a public reader."
      : "";
    evidence.push({
      ...structuralEvidence(
        "publisher.live",
        "Live casino page served at this domain",
        `The domain answered with a working casino page ("${context.pageTitle ?? "untitled"}").${shellNote} A reachable site is evidence the operator exists; it says nothing yet about licensing or fairness.`,
        8,
        "publisher"
      )
    });
  }
  if (!mentionsRegulator) {
    evidence.push({ ...structuralEvidence("publisher.nolicence", "No licence disclosure in the readable text", "No regulator name or licence number appeared in the text this scan could read. Many licensed brands publish the licence only in a footer modal or after login, so this is context and carries no penalty.", 0, "publisher") });
  } else {
    evidence.push({ ...structuralEvidence("publisher.licence", "Licence disclosure found on the publisher's page", "The page names a regulator and/or licence number. Publisher claims are checked separately against registers above — a claim on a page is not proof.", 1, "publisher") });
  }
  if (licenceMentions.some((mention) => /anjouan|comoros/i.test(mention.regulator))) {
    evidence.push({ ...structuralEvidence("publisher.lowtier", "Licence claims a low-supervision jurisdiction", "The page names Anjouan (Comoros). This jurisdiction publishes minimal public data, so claims cannot be independently checked. That is not the same as an unlawful site.", -3, "publisher") });
  }
  const years = page.copyrightYears ?? [];
  const newest = years.length ? Math.max(...years) : Number.NaN;
  const currentYear = new Date(context.now).getUTCFullYear();
  if (Number.isFinite(newest) && newest < currentYear - 1) {
    evidence.push({ ...structuralEvidence("publisher.stale", "Stale copyright date", `The footer shows ${newest}. Licensed operators usually keep this current; stale footers are common on abandoned or cloned sites.`, -5, "publisher") });
  }
  if (page.advertisedBonus) {
    evidence.push({ ...structuralEvidence("publisher.bonus", "Aggressive bonus language", "The page advertises large bonus percentages or “no-deposit” offers. This alone is not fraud, but licensed operators are usually constrained on bonus wording.", -1, "publisher") });
  }
  const evidenceHints = page.brandHints ?? [];
  if (evidenceHints.length) {
    evidence.push({ ...structuralEvidence("publisher.brands", "Trust markers on the page", `The page references ${evidenceHints.slice(0, 6).join(", ")}. Badges and seals can be copied; only the register check above is meaningful.`, 1, "publisher") });
  }
  return { id: "publisher", label, status: evidence.some((item) => item.state === "warn") ? "warn" : "ok", evidence, summary: "Publisher-page claims analysed." };
}

/* ------------------------------------------------------------------ */
/* 8. Slot URL and game-provider provenance                          */
/* ------------------------------------------------------------------ */

export interface GameClaim {
  /** Game title parsed from the URL path or read from the page heading. */
  title?: string;
  /** Game slug parsed from the URL path (parallel to `slug`, which is the studio). */
  game?: string;
  /** Studio name read from the page text, when the page names one. */
  provider?: string;
  /** Studio slug parsed from the URL path (never guessed from prose). */
  slug?: string;
  /** True when the submitted URL is a game route rather than a homepage. */
  isGameUrl?: boolean;
  /** Game URL itself, so the report can quote what was actually submitted. */
  url?: string;
  /** Brand names the page displays, for branded-game mismatch checks. */
  brands?: string[];
  /** Licence mentions found on the page. */
  mentionsRegulator?: boolean;
}

/**
 * The "cheap provider with re-skinned slots" complaint, made checkable.
 *
 * Three concrete patterns, each backed by a fact the scan already holds:
 *
 * 1. **Unknown studio.** The path names a provider that is not in the studio
 *    allowlist. Reported as an unknown name with zero penalty — thousands of
 *    legitimate white-label studios exist and none publishes a public register.
 * 2. **Branded game, wrong studio.** The URL plays a famous title (Sweet Bonanza,
 *    Money Train) attributed to a different studio than the one that publishes it.
 *    That is the signature of a re-skin, and it is penalised.
 * 3. **Clone hub.** A slot URL on a host with no licence disclosure whose brand
 *    name does not match the route of a licensed brand: games presented under
 *    another operator's name. Penalised hard enough to reach the fake band.
 *
 * The check never speculates: with no game URL and no page text it reports a
 * skip, and nothing here can turn a licensed homepage into a fake verdict.
 */
export function checkGame(context: CheckContext, claim: GameClaim): CheckResult {
  const evidence: EvidenceItem[] = [];
  const label = "Slot URL and game provider";
  const isGame = Boolean(claim.isGameUrl);
  const slug = (claim.slug ?? "").trim();
  const title = (claim.title ?? "").trim();
  if (!isGame && !slug && !title) {
    return { id: "game", label, status: "skipped", evidence, summary: "The submitted URL is an operator homepage, not a slot page." };
  }

  const studio = findStudio(slug);
  const parsedGame = gameTitle(claim.game ?? title);
  const branded = brandedGame(claim.game ?? slug ?? title);

  // 1. The studio named in the URL.
  if (slug && isRouteWord(slug)) {
    evidence.push({ ...structuralEvidence("game.route", "Game route without a named studio", "The URL is a game route but names no studio (it uses a generic word such as “play” or “casino”). Nothing can be attributed to a provider from this address alone.", 0, "game") });
  } else if (studio) {
    evidence.push({
      id: "game.studio", checkId: "game", state: "ok", source: "independent", weight: 3, sourceUrl: studio.url, checkedAt: now(),
      label: `Known game studio: ${studio.name}`,
      detail: `The URL names ${studio.name}, a game studio with a public corporate presence. A named studio is a small positive: re-skinned clone sites rarely reference the actual studio, and the studio is a source you can check separately.`
    });
  } else if (slug) {
    evidence.push({
      id: "game.studio.unknown", checkId: "game", state: "warn", source: "independent", weight: -14, checkedAt: now(),
      label: "Game studio in the URL has no public record",
      detail: `The URL attributes this game to “${slug}”, which does not match any studio with a public corporate presence. That is exactly what a re-skinned — “cheap” — provider looks like: the name on the route belongs to nobody, so the software cannot be audited, licensed or traced. Confirm the studio name against the game's own “about” page before playing.`
    });
  }

  // 2. A famous game attributed to the wrong studio, or to nobody.
  if (branded) {
    if (slug && !branded.domain.test(slug)) {
      // Two different stories hide behind one mismatch. If the studio on the route
      // is itself a real company, the likeliest reading is a catalogue typo or a
      // white-label deal, and the report says so at low weight. If the route names
      // a studio nobody has heard of, it is the re-skin pattern and it is decisive.
      const knownSlug = Boolean(studio);
      evidence.push({
        id: "game.mismatch",
        checkId: "game",
        state: knownSlug ? "warn" : "fail",
        source: "independent",
        weight: knownSlug ? -8 : -32,
        checkedAt: now(),
        label: knownSlug ? "Famous game filed under a different studio" : "Famous game credited to a studio that does not exist",
        detail: knownSlug
          ? `“${parsedGame ?? claim.game}” is a ${branded.label} title, but this route files it under ${studio!.name}. Both are real companies, so the likeliest explanation is a catalogue or white-label mix-up rather than a fake game — worth confirming on the game's own “about” screen.`
          : `“${parsedGame ?? claim.game}” is a ${branded.label} title, but the URL credits “${slug}”, which is not a studio with any public record. Re-skinning another studio's game under a made-up provider name is the standard pattern of fake slot sites: the graphics are copied, the payout engine is not the original.`
      });
    } else if (!slug) {
      evidence.push({
        id: "game.branded", checkId: "game", state: "info", source: "independent", weight: 1, checkedAt: now(),
        label: `Branded game on the page: ${branded.label}`,
        detail: `“${parsedGame ?? claim.game}” is a ${branded.label} title. No studio was named in the URL, so the report cannot attribute it; the in-game “about” screen usually names the provider.`
      });
    }
  }

  // 3. The clone-hub pattern: game URL, no licence disclosure, no trading name
  //    match to the host. This is the configuration that serves somebody else's
  //    library under a throwaway brand.
  const hostBrand = context.root.split(".")[0];
  // A generic first label (“casino”, “slot”) cannot be compared to the brand shown
  // on the page; only a distinctive one tells us anything about a mismatch.
  const distinctiveBrand = hostBrand.length >= 4 && !GENERIC_DOMAIN_WORDS.has(hostBrand);
  const pageBrands = (claim.brands ?? []).map((value) => value.toLowerCase()).filter((value) => value.length >= 3);
  const brandMismatch = distinctiveBrand && pageBrands.length > 0
    && !pageBrands.some((value) => value.includes(hostBrand) || hostBrand.includes(value));
  // "Don't know" is not "no licence". The flag is only set when the page was
  // actually read and contained no regulator name; an unread page proves nothing.
  const noLicence = claim.mentionsRegulator === false;
  if (isGame && noLicence && (slug || title)) {
    const weakBrand = brandMismatch || !pageBrands.length;
    evidence.push({
      id: "game.clone", checkId: "game", state: weakBrand ? "fail" : "warn", source: "structural", weight: weakBrand ? -30 : -12, checkedAt: now(),
      label: "Unlicensed slot page with third-party game branding",
      detail: weakBrand
        ? `This is a slot URL, the page names no regulator or licence anywhere in the readable text, and the brand it displays does not match the domain. Serving another operator's game catalogue from an unlicensed host under a different brand is the fake-slot pattern: the games may be copied builds, and there is no regulator to appeal to if payouts are refused.`
        : `This is a slot URL and no regulator or licence number appears in the readable text. Licensed operators usually publish the licence at least in a footer modal; its absence is context, not proof — many legal brands keep it behind a “Legal” tab.`
    });
  }

  // 4. Publisher-side studio reference (read from the page, not the URL).
  const pageProvider = (claim.provider ?? "").trim();
  if (pageProvider) {
    const pageStudio = findStudio(pageProvider);
    evidence.push({
      id: "game.provider",
      checkId: "game",
      state: pageStudio ? "ok" : "info",
      source: "publisher",
      weight: pageStudio ? 2 : 0,
      checkedAt: now(),
      label: pageStudio ? `Page references a known studio: ${pageStudio.name}` : "Page references a studio with no public record",
      detail: pageStudio
        ? `The page text names ${pageStudio.name}. That is a publisher-side clue: it is not a signed game-binary check, and clones copy badge rows verbatim.`
        : `The page names “${pageProvider}”, which matches no studio with a public record. Publisher text is copied easily, so this carries no penalty on its own.`
    });
  }

  if (/demo|free play|fun mode/i.test(`${title} ${parsedGame ?? ""}`)) {
    evidence.push({ ...structuralEvidence("game.demo", "Demo-mode page", "The URL describes a demo or free-play page. Demo pages are usually hosted by the provider or a legitimate operator.", 0, "game") });
  }

  const failed = evidence.some((item) => item.state === "fail");
  const summary = failed
    ? "The game URL shows re-skin or clone patterns."
    : studio
      ? `Game URL names a known studio (${studio.name}).`
      : isGame
        ? "Game URL parsed; no studio record matched."
        : "Game-page context collected.";
  return { id: "game", label, status: failed ? "fail" : evidence.some((item) => item.state === "warn") ? "warn" : "ok", evidence, summary };
}

/* ------------------------------------------------------------------ */
/* 8b. Clone profile (aggregate, runs after the other page checks)     */
/* ------------------------------------------------------------------ */

const BULLETPROOF_HOSTS = /ddos-guard|anonymouse|prq\.|flokinet|njalla|smarthost|m247/i;

export interface ProfileInput {
  isGameUrl: boolean;
  gameProvider?: string;
}

/**
 * The "is this a real casino at all?" question, answered by the *combination* of
 * signals rather than any single one.
 *
 * Every fact below is individually weak and individually common among honest
 * sites. What is not common is all of them on one domain: a brand glued to a
 * number (`hotskins31`), registered weeks ago, hiding behind bulletproof hosting,
 * serving slot routes with no licence anywhere and no register, catalogue or
 * review trace. That combination is the clone profile, and a scan that finds it
 * says so in `fake` instead of showing a politely low score.
 *
 * The check emits exactly one item so the report stays readable, and it requires
 * at least three of five facts before it fires.
 */
export function checkProfile(context: CheckContext, others: CheckResult[], input: ProfileInput): CheckResult {
  const evidence: EvidenceItem[] = [];
  const label = "Clone profile (combined signals)";
  const done = (id: string) => others.find((check) => check.id === id);

  const brand = context.root.split(".")[0];
  const numbered = /[a-z]{3,}\d{1,3}$/i.test(brand) && !/^[a-z]+\d{0,2}(?:casino|bet|win|play|slot)$/i.test(brand);

  const rdap = done("rdap");
  const created = rdap?.evidence.find((item) => item.id === "rdap.created");
  const young = Boolean(created && /registered recently/i.test(created.label));

  const licence = done("licence");
  const noRegister = Boolean(licence && !licence.evidence.some((item) => item.weight > 0));

  const publisher = done("publisher");
  const noLicenceText = Boolean(publisher?.evidence.some((item) => item.id === "publisher.nolicence"));

  const catalogue = done("catalog");
  const noCatalogue = Boolean(catalogue?.evidence.some((item) => item.id === "catalog.none"));

  const dns = done("dns");
  const bulletproof = Boolean(dns?.evidence.some((item) => /ddos-guard|bulletproof/i.test(`${item.label} ${item.detail}`)) || BULLETPROOF_HOSTS.test(context.root));

  // A domain that does not resolve is dead, not a scam. The DNS check already says
  // so; stacking a clone verdict on top would accuse a name that hosts nothing.
  const unresolvedDomain = Boolean(
    dns?.evidence.some((item) => item.id === "dns.nxdomain")
    || (dns && /does not resolve/i.test(dns.summary))
  );

  const flags: string[] = [];
  if (numbered) flags.push(`the brand “${brand}” is a name with a number appended, the pattern of clone domains registered in bulk`);
  if (young) flags.push("the domain was registered weeks ago");
  if (noRegister) flags.push("no regulator register lists it");
  if (noLicenceText) flags.push("no licence or regulator appears anywhere in the readable page text");
  if (noCatalogue) flags.push("no review catalogue has ever listed the brand");
  if (bulletproof) flags.push("it is served from hosting repeatedly named in abuse reports");

  if (unresolvedDomain) {
    return {
      id: "profile",
      label,
      status: "info",
      evidence: [],
      summary: "The domain does not resolve, so there is nothing to profile."
    };
  }
  if (flags.length >= 3) {
    evidence.push({
      id: "profile.clone",
      checkId: "profile",
      state: "fail",
      source: "structural",
      weight: -45,
      checkedAt: now(),
      label: "This domain matches the fake-casino profile",
      detail: `Individually each fact is weak; together they describe a throwaway clone rather than an operator: ${flags.join("; ")}. Nothing in this scan ties the casino to a regulator, a licensed studio or a public track record, and the games on a page like this are commonly re-skinned copies. Treat the account, the balance and the “winnings” as unbacked.`
    });
  } else if (flags.length === 2 && input.isGameUrl) {
    evidence.push({
      id: "profile.thin",
      checkId: "profile",
      state: "warn",
      source: "structural",
      weight: -10,
      checkedAt: now(),
      label: "Slot page with a thin operator trail",
      detail: `Two independent signals line up against this domain: ${flags.join("; ")}. That is not enough to call it a clone, but it means the game on this page cannot be traced to a licensed studio or a regulator.`
    });
  }

  const fired = evidence.some((item) => item.state === "fail");
  return {
    id: "profile",
    label,
    status: fired ? "fail" : evidence.length ? "warn" : "info",
    evidence,
    summary: fired
      ? `Combined clone signals (${flags.length}): throwaway-brand pattern.`
      : evidence.length
        ? "Partial clone pattern on a slot page."
        : "No combined clone pattern."
  };
}

/* ------------------------------------------------------------------ */
/* 9. Blocklist / scanner engine                                     */
/* ------------------------------------------------------------------ */

const FREE_HOSTING = /(?:^|\.)(?:wixsite\.com|webflow\.io|github\.io|netlify\.app|vercel\.app|pages\.dev|blogspot\.com|wordpress\.com|weebly\.com|jimdo\.com|glitch\.me|repl\.co|carrd\.co|notion\.site|myshopify\.com)$/;
const THROWAWAY_MAIL = /mailinator|guerrillamail|10minutemail|tempmail|yopmail/i;

export function checkInfrastructure(context: CheckContext): CheckResult {
  const evidence: EvidenceItem[] = [];
  const label = "Infrastructure signals";
  if (FREE_HOSTING.test(context.hostname)) {
    evidence.push({ ...structuralEvidence("infra.freehost", "Hosted on a free website platform", "A gambling site on shared/free hosting is unusual for a licensed operator and common for disposable clones.", -18, "infra") });
  }
  if (/\.(?:tk|ml|ga|cf|gq)$/.test(context.root)) {
    evidence.push({ ...structuralEvidence("infra.freetld", "Free/at-cost top-level domain", "The domain uses a namespace historically associated with registration abuse. Weak signal, low weight.", -6, "infra") });
  }
  if (THROWAWAY_MAIL.test(context.page?.detail ?? "")) {
    evidence.push({ ...structuralEvidence("infra.mail", "Disposable email provider referenced", "The page references a disposable email service. Support quality is likely low; this is not proof of fraud.", -4, "infra") });
  }
  return { id: "infra", label, status: evidence.length ? "warn" : "info", evidence, summary: evidence.length ? "Infrastructure risk patterns found." : "No infrastructure risk patterns." };
}

export function emptyRegistry(): RegistryDataset { return EMPTY_REGISTRY; }
export function registryIndex(dataset: RegistryDataset): RegistryIndex { return buildIndex(dataset); }
export type { LicenceRecord, LicenceStatusKind, RegistryDataset, RegistryIndex };
export { registrableDomain };

/* ------------------------------------------------------------------ */
/* 10. Domain history (Wayback Machine)                                */
/* ------------------------------------------------------------------ */

export interface WaybackResponse {
  archived_snapshots?: { closest?: { url?: string; timestamp?: string; status?: string } };
  url?: string;
}

/**
 * Wayback availability API: no key, CORS-enabled, and a genuinely useful signal.
 * A casino brand that has been online for years has captures; a domain registered
 * last week and dressed as an established casino usually does not.
 */
export function analyseArchive(data: WaybackResponse): ArchiveSummary {
  const closest = data.archived_snapshots?.closest;
  if (!closest?.timestamp) return { available: false };
  const stamp = closest.timestamp;
  return {
    available: true,
    firstCapture: `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`,
    latestCapture: `${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}`,
    captures: 1
  };
}

export function checkArchive(context: CheckContext, archive: ArchiveSummary | undefined): CheckResult {
  const label = "Domain history (web archive)";
  const evidence: EvidenceItem[] = [];
  if (!archive) {
    return { id: "archive", label, status: "skipped", evidence: [structuralEvidence("archive.unavailable", "Archive lookup unavailable", "The public web archive could not be reached. No history was inferred either way.", 0, "independent")], summary: "Archive unavailable — not scored." };
  }
  if (!archive.available) {
    return {
      id: "archive", label, status: "info",
      evidence: [structuralEvidence(
        "archive.none",
        "No web-archive captures found",
        "The Internet Archive holds no snapshot of this domain. New brands legitimately launch all the time, so this is a weak negative signal with a small weight, never proof of fraud.",
        -4,
        "independent"
      )],
      summary: "No archive captures found."
    };
  }
  const firstCapture = archive.firstCapture as string;
  const ageYears = (context.now - Date.parse(`${firstCapture}T00:00:00Z`)) / (365.25 * 86_400_000);
  const weight = ageYears >= 7 ? 10 : ageYears >= 3 ? 7 : ageYears >= 1 ? 4 : 1;
  evidence.push({
    id: "archive.history",
    checkId: "archive",
    state: "ok",
    source: "independent",
    weight,
    sourceUrl: `https://web.archive.org/web/*/${context.root}/*`,
    checkedAt: now(),
    label: `Public web history since ${firstCapture}`,
    detail: `The Internet Archive has captured this domain since ${firstCapture.slice(0, 4)} (${ageYears.toFixed(1)} years). A long public history is meaningful supporting evidence — it is hard to fake and expensive to wait out, though scammers also take over old domains.`
  });
  return { id: "archive", label, status: "ok", evidence, summary: `Indexed in the web archive since ${firstCapture}.` };
}

/* ------------------------------------------------------------------ */
/* 11. Public threat / blocklists                                      */
/* ------------------------------------------------------------------ */

/**
 * Keyless public threat feeds. A phishing/malware hit next to a gambling brand is a
 * serious signal; a clean result is only weak positive evidence because none of these
 * lists claim to enumerate fraudulent casinos.
 */
export async function collectThreats(
  fetcher: typeof fetch,
  root: string,
  signal?: AbortSignal,
  relay?: { openphish?: { ok?: boolean; status?: number; body?: string }; urlhaus?: { ok?: boolean; status?: number; body?: string }; spamhaus?: { ok?: boolean; status?: number; body?: string } }
): Promise<ThreatSummary> {
  /**
   * Three keyless sources, in priority order:
   *
   *  - OpenPhish publishes a plain-urls list of live phishing sites;
   *  - URLhaus used to serve a keyless hostfile, but abuse.ch returns HTTP 410
   *    for anonymous exports since 2026, so it is a best-effort extra;
   *  - Spamhaus' domain reputation API flags bulk-registered and abused domains.
   *
   * When the relay answered, its bodies are reused: a browser cannot read
   * OpenPhish's 400 kB feed together with everything else under the six-connection
   * limit, which is why the threat check used to come back empty in real scans.
   */
  const listed: ThreatSummary["listed"] = [];
  let checked = 0;
  const bodies: Record<string, string> = {};

  const fromRelay = (body?: string) => (body && body.length > 500 ? body : undefined);
  if (relay) {
    const openphish = fromRelay(relay.openphish?.body);
    const urlhaus = fromRelay(relay.urlhaus?.body);
    if (openphish) { bodies.openphish = openphish; checked += 1; }
    if (urlhaus) { bodies.urlhaus = urlhaus; checked += 1; }
    if (relay.spamhaus?.ok && relay.spamhaus.body) {
      try {
        const data = JSON.parse(relay.spamhaus.body) as { asn?: number; country?: string; listings?: number };
        checked += 1;
        const listings = Number(data.listings ?? 0);
        if (listings > 0) {
          listed.push({
            list: "Spamhaus",
            detail: `Spamhaus' domain reputation API lists ${root} in ${listings} blocklist${listings === 1 ? "" : "s"} (AS${data.asn ?? "?"}, ${data.country ?? "??"}). Bulk abuse listings are a warning about the host, not proof the casino is fake.`,
            url: "https://check.spamhaus.org/",
            weight: -18
          });
        }
      } catch { /* the API may answer with a non-JSON block page */ }
    }
  }

  if (!checked) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    const fetchList = async (url: string) => {
      try {
        const response = await fetcher(url, { signal: controller.signal, headers: { Accept: "text/plain" }, mode: "cors" });
        if (!response.ok) return { ok: false as const, status: response.status };
        const body = await response.text();
        if (body.length < 500) return { ok: false as const, status: 0 };
        return { ok: true as const, body };
      } catch {
        return { ok: false as const, status: 0 };
      }
    };
    try {
      const [openphish, urlhaus] = await Promise.all([
        fetchList("https://openphish.com/feed.txt"),
        fetchList("https://urlhaus.abuse.ch/downloads/hostfile/")
      ]);
      if (openphish.ok) { bodies.openphish = openphish.body; checked += 1; }
      if (urlhaus.ok) { bodies.urlhaus = urlhaus.body; checked += 1; }
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  if (bodies.openphish) {
    for (const line of bodies.openphish.split("\n")) {
      const candidate = line.trim();
      if (!candidate || candidate.startsWith("#")) continue;
      let host: string;
      try { host = new URL(candidate).hostname.toLowerCase(); } catch { continue; }
      if (host === root || host.endsWith(`.${root}`)) {
        listed.push({
          list: "OpenPhish",
          detail: `OpenPhish lists ${host} as an active phishing site. A casino brand sharing a host with a phishing page is a serious warning sign.`,
          url: "https://openphish.com/",
          weight: -50
        });
      }
    }
  }

  if (bodies.urlhaus) {
    for (const line of bodies.urlhaus.split("\n")) {
      if (!line.startsWith("0.0.0.0") && !line.startsWith("127.0.0.1")) continue;
      const host = line.trim().split(/\s+/)[1]?.toLowerCase();
      if (!host) continue;
      if (host === root || host.endsWith(`.${root}`)) {
        listed.push({
          list: "URLhaus (abuse.ch)",
          detail: `abuse.ch lists ${host} in its malware/phishing feed. A casino brand should never share a host with known malware distribution.`,
          url: "https://urlhaus.abuse.ch/browse/",
          weight: -60
        });
      }
    }
  }

  if (!checked) return { checked: 0, listed: [], error: "threat feeds unreachable" };
  return { checked, listed };
}

export function checkThreats(threat: ThreatSummary | undefined): CheckResult {
  const label = "Public threat & blocklists";
  const evidence: EvidenceItem[] = [];
  if (!threat || threat.checked === 0) {
    return {
      id: "threat", label, status: "info",
      evidence: [structuralEvidence("threat.unavailable", "Threat feeds unreachable — excluded from scoring", "Public abuse feeds could not be reached from this network. An unavailable feed is never counted as a clean or a dirty result, and it says nothing about the operator.", 0, "independent")],
      summary: "Threat feeds unavailable — not scored."
    };
  }
  for (const hit of threat.listed) {
    evidence.push({
      id: `threat.${hit.list.replace(/\W+/g, "").toLowerCase()}`,
      checkId: "threat",
      state: "fail",
      source: "independent",
      weight: hit.weight,
      sourceUrl: hit.url,
      checkedAt: now(),
      label: `Listed by ${hit.list}`,
      detail: hit.detail
    });
  }
  if (!threat.listed.length) {
    evidence.push({
      ...structuralEvidence("threat.clean", "No malware or phishing listing", `Checked ${threat.checked} public abuse feed${threat.checked === 1 ? "" : "s"} and found no listing. This rules out known malware hosting; it does not vouch for fairness or licensing.`, 3, "independent")
    });
  }
  return {
    id: "threat",
    label,
    status: threat.listed.length ? "fail" : "ok",
    evidence,
    summary: threat.listed.length ? `Listed on ${threat.listed.length} threat feed${threat.listed.length === 1 ? "" : "s"}.` : `Clean on ${threat.checked} abuse feed${threat.checked === 1 ? "" : "s"}.`
  };
}


/* ------------------------------------------------------------------ */
/* 12. Public casino catalogue                                         */
/* ------------------------------------------------------------------ */

/**
 * Discovery check. Large review catalogues (casino.ru publishes ~750 operator
 * reviews) answer a different question than a register: "is this a known, reviewed
 * brand at all?" A catalogue listing is evidence the operator is real and long-lived.
 * It is deliberately weighted below licensing and can never make a site look licensed.
 */
export function checkCatalog(context: CheckContext, entry: CatalogEntry | undefined): CheckResult {
  const label = "Public casino catalogue";
  const evidence: EvidenceItem[] = [];
  if (!entry) {
    return {
      id: "catalog",
      label,
      status: "info",
      evidence: [structuralEvidence(
        "catalog.none",
        "Not listed in the public review catalogue",
        "The brand is absent from the catalogue this snapshot indexes. Many perfectly legitimate operators are missing from it, especially in newer markets, so this carries no penalty.",
        0,
        "independent"
      )],
      summary: "No catalogue entry for this brand."
    };
  }

  const rating = entry.rating;
  const crowd = entry.reviews ? `${entry.reviews} player reviews` : "a maintained review page";
  evidence.push({
    id: "catalog.listed",
    checkId: "catalog",
    state: "ok",
    source: "independent",
    weight: rating && rating >= 80 ? 14 : 10,
    sourceUrl: entry.url,
    checkedAt: now(),
    label: rating ? `Reviewed catalogue entry · rated ${rating}/100` : "Listed in the public casino catalogue",
    detail: `${entry.name} has a published review in the catalogue with ${crowd}${entry.userRating !== undefined ? ` (players: ${entry.userRating}/100)` : ""}${entry.bonusHint ? `; advertised offer: ${entry.bonusHint}` : ""}. A maintained, rated review page implies an operator with real traffic, support and a track record — it does not imply licensing.`
  });

  // Onshore catalogue: casino.ru curates Russian-facing operators, and brands listed
  // there with an offshore licence (Curaçao, Anjouan) are exactly the ones players
  // report payment problems against. Presence is discovery only.
  if (entry.country && /^(CV|CW|AN|KZ|UA|RU|BY)$/i.test(entry.country)) {
    evidence.push({
      id: "catalog.onshore",
      checkId: "catalog",
      state: "info",
      source: "independent",
      weight: 0,
      sourceUrl: entry.url,
      checkedAt: now(),
      label: "Russian-language market listing",
      detail: "The catalogue lists this operator for the Russian-speaking market, a jurisdiction with no onshore online-gambling licensing. The review is evidence the brand is known to players, not that it may legally serve them."
    });
  }

  if (entry.licenceHint) {
    evidence.push({
      id: "catalog.licence-claim",
      checkId: "catalog",
      state: "info",
      source: "independent",
      weight: 0,
      sourceUrl: entry.url,
      checkedAt: now(),
      label: `Review page cites a ${entry.licenceHint} licence (catalogue claim)`,
      detail: "The review portal says this operator holds a licence issued by that regulator. It is a claim by a third-party catalogue, not a register lookup, so it never counts as licence evidence on its own — the register check above decides that."
    });
  }

  if (entry.licensedBy) {
    evidence.push({
      id: "catalog.licensed",
      checkId: "catalog",
      state: "info",
      source: "registry",
      weight: 6,
      sourceUrl: entry.url,
      checkedAt: now(),
      label: `Catalogue brand also appears in a register (${entry.licensedBy})`,
      detail: `The same brand name appears in the ${entry.licensedBy} register snapshot, which lets the licence check above weigh the match instead of treating the site as unknown.`
    });
  }

  if (rating !== undefined && rating < 50) {
    evidence.push({
      id: "catalog.low",
      checkId: "catalog",
      state: "warn",
      source: "independent",
      weight: -8,
      sourceUrl: entry.url,
      checkedAt: now(),
      label: `Catalogue rating is low (${rating}/100)`,
      detail: "The catalogue rates this operator poorly. Player-facing ratings are subjective and can be gamed in both directions, so the weight is modest."
    });
  }

  return {
    id: "catalog",
    label,
    status: "ok",
    evidence,
    summary: rating ? `Reviewed in the public catalogue (${rating}/100).` : "Reviewed in the public catalogue."
  };
}

/**
 * Cyrillic catalogue names transliterated to Latin, so a Russian-facing brand
 * ("Покердом") still matches its domain ("pokerdom.com"). Not a full standard —
 * only the mapping that changes the Latin skeleton of common casino names.
 */
const CYRILLIC: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "i",
  к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f",
  х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya",
  і: "i", ї: "i", є: "e", ґ: "g"
};
export const transliterate = (value: string) => value
  .toLowerCase()
  .split("")
  .map((character) => CYRILLIC[character] ?? character)
  .join("")
  .replace(/[^a-z0-9]/g, "");

/** Looks a brand up in the catalogue snapshot by slug or display name. */
export function findCatalogEntry(dataset: CatalogDataset | undefined, root: string, brandHints: string[] = []): CatalogEntry | undefined {
  if (!dataset?.entries?.length) return undefined;
  const brandToken = root.split(".")[0].toLowerCase();
  // "7k.com" is a real brand, so short-but-unambiguous tokens must be matchable;
  // generic words ("bet", "casino") still never reach the catalogue.
  const core = brandToken.replace(/[^a-z0-9]/g, "");
  if (core.length < 2 || GENERIC_DOMAIN_WORDS.has(core)) return undefined;
  // A domain may drop or join the word "casino": 7k.com ↔ casino-7k, catcasino.com ↔ casino-cat.
  // English "money", "play", "star", "win"… versus how a Russian catalogue spells
  // them: "mani", "pley", "star", "vin". Comparing both spellings is what lets
  // dragon-money.com meet the catalogue entry "Драгон Мани".
  const SPELLING_PAIRS: Array<[RegExp, string]> = [[/money/g, "mani"], [/play/g, "pley"], [/star/g, "star"], [/win/g, "vin"], [/lucky/g, "laki"], [/club/g, "klub"]];
  const respell = (value: string) => {
    let out = value;
    for (const [pattern, replacement] of SPELLING_PAIRS) out = out.replace(pattern, replacement);
    return out;
  };
  const variants = [core, core.replace(/^casino/, ""), core.replace(/casino$/, ""), core.replace(/casino/g, "")]
    .flatMap((value) => [value, respell(value)])
    .filter((value, index, all) => value.length >= 2 && all.indexOf(value) === index);
  const normalise = (value: string) => transliterate(value);
  const hints = brandHints.map(normalise).filter((hint) => hint.length >= 4);
  const exact = dataset.entries.find((entry) => {
    const slug = normalise(entry.slug);
    if (slug === core || slug === `casino${core}` || normalise(entry.name) === core) return true;
    // Cyrillic catalogue names transliterate to a Latin alias ("Драгон Мани" →
    // "dragonmani"); accept an alias only on an exact match, never a prefix.
    // Compare every alias against every variant: "catcasino.com" matches the alias
    // "cat" once the "casino" suffix is dropped from the domain.
    return (entry.aliases ?? []).some((alias) => {
      const key = normalise(alias).replace(/-/g, "");
      return variants.includes(key) || variants.includes(respell(key));
    });
  });
  if (exact) return exact;
  // A catalogue name may carry a suffix ("Riobet casino"); only accept a strong prefix match.
  // Hyphenated names are matched on their joined form ("dragon-money.com" → "dragonmoney").
  return dataset.entries.find((entry) => {
    const name = normalise(entry.name);
    const joined = name.replace(/^casino/, "");
    const slugJoined = normalise(entry.slug).replace(/^casino/, "").replace(/casino$/, "");
    return variants.some((variant) =>
      (name.startsWith(variant) && name.length - variant.length <= 12)
      || (joined.startsWith(variant) && joined.length - variant.length <= 12)
      || (slugJoined.startsWith(variant) && slugJoined.length - variant.length <= 12));
  }) ?? (hints.length
    ? dataset.entries.find((entry) => hints.includes(normalise(entry.name)))
    : undefined);
}
