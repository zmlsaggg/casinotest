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
  method: "direct" | "reader" | "none";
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
}

export const now = () => new Date().toISOString();

export function structuralEvidence(id: string, label: string, detail: string, weight: number, checkId = "structure"): EvidenceItem {
  return { id, checkId, state: weight < 0 ? "warn" : "info", label, detail, source: "structural", weight, checkedAt: now() };
}

/* ------------------------------------------------------------------ */
/* 1. Regulator registry coverage and exact-domain licence matching    */
/* ------------------------------------------------------------------ */

const SKIP_COUNTRIES = new Set(["US", "AU", "CA", "NZ"]);
const COUNTRY_NAMES: Record<string, string> = {
  GB: "the United Kingdom", SE: "Sweden", MT: "Malta", NL: "the Netherlands", DE: "Germany",
  CW: "Curaçao", GI: "Gibraltar", IM: "the Isle of Man", IE: "Ireland", DK: "Denmark",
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

export function checkClaimedLicenceNumber(url: string, context: CheckContext, claimed?: string): CheckResult {
  const evidence: EvidenceItem[] = [];
  const number = (claimed ?? "").trim();
  if (number.length < 4) return { id: "claim", label: "Claimed licence number", status: "skipped", evidence, summary: "No licence number was found on the page." };
  const hits = findLicenceByNumber(context.index, number);
  if (!hits.length) {
    evidence.push({ id: "claim.number", checkId: "claim", state: "warn", source: "registry", weight: -8, checkedAt: now(), label: "Claimed licence number not found in registers", detail: `The page states “${number}”. It was not found in the loaded regulator snapshots (a regulator may publish it in a register this project does not sync yet).` });
    return { id: "claim", label: "Claimed licence number", status: "warn", evidence, summary: "Claimed licence number not found in the loaded registers." };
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

async function getJson<T>(context: CheckContext, url: string, timeout: number): Promise<T> {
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
  try {
    const data = await getJson<{ Answer?: Array<{ type: number; data: string }>; Authority?: Array<{ type: number; data: string }> }>(context, `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(context.root)}&type=SOA`, 6000);
    const soa = data.Answer?.find((answer) => answer.type === 6)?.data;
    const ns = /^\S+\s+\S+\s+\d+\s+\d+\s+\d+\s+\d+\s+\d+\s+(\S+)\.?$/.exec(soa ?? "")?.[1];
    const nsData = await getJson<{ Answer?: Array<{ type: number; data: string }> }>(context, `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(context.root)}&type=NS`, 6000);
    const nameservers = (nsData.Answer ?? []).filter((answer) => answer.type === 2).map((answer) => answer.data.replace(/\.$/, ""));
    const primary = (ns ?? nameservers[0] ?? "").toLowerCase();
    if (nameservers.length) {
      const collapsed = new Set(nameservers.map((server) => server.split(".").slice(-2).join(".")));
      if (collapsed.size === 1) {
        evidence.push({ id: "dns.ns", checkId: "dns", state: "info", source: "network", weight: -2, checkedAt: now(), label: "Single nameserver provider", detail: `All nameservers point to one provider (${[...collapsed][0]}). Legitimate sites often use this; it only reduces resilience.` });
      } else {
        evidence.push({ id: "dns.ns", checkId: "dns", state: "info", source: "network", weight: 2, checkedAt: now(), label: "Nameservers", detail: nameservers.slice(0, 4).join(", ") });
      }
    }
    const parked = /sedo|parkingcrew|bodis|dan\.com|hugedomains|afternic|domainmarket|park\.io|above\.com|uniregistry|namecheap\.parking/.test(primary);
    if (parked) evidence.push({ id: "dns.parked", checkId: "dns", state: "fail", source: "network", weight: -45, checkedAt: now(), label: "Domain parked for sale", detail: `The nameservers (${primary}) belong to a domain-parking or marketplace service. A parked domain is not a live casino.` });
    const blocked = /bodis|adsense/.test(primary);
    if (!nameservers.length && !soa) evidence.push({ id: "dns.empty", checkId: "dns", state: "warn", source: "network", weight: -10, checkedAt: now(), label: "No SOA/NS answer", detail: "The DNS resolver returned no SOA or NS record. The domain may be inactive." });
    const mx = await getJson<{ Answer?: Array<{ type: number; data: string }> }>(context, `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(context.root)}&type=MX`, 5000);
    const mail = (mx.Answer ?? []).filter((answer) => answer.type === 15).map((answer) => answer.data.toLowerCase());
    if (mail.some((record) => /improvmx|forwardemail|cloudflare\.net$/.test(record))) {
      evidence.push({ id: "dns.mx.forward", checkId: "dns", state: "info", source: "network", weight: -1, checkedAt: now(), label: "Email is forwarded, not hosted", detail: "MX records point at forwarding services. This is common for landing pages and rare for licensed operators with support mailboxes." });
    } else if (mail.length) evidence.push({ id: "dns.mx", checkId: "dns", state: "info", source: "network", weight: 1, checkedAt: now(), label: "Mail exchanger configured", detail: mail.slice(0, 3).join(", ") });
    if (blocked) evidence.push({ id: "dns.blocked", checkId: "dns", state: "fail", source: "network", weight: -35, checkedAt: now(), label: "Nameserver indicates a blocked/placeholder page", detail: "The nameservers are commonly associated with advertising parking pages." });
  } catch (error) {
    evidence.push({ id: "dns.error", checkId: "dns", state: "error", source: "network", weight: 0, checkedAt: now(), label: "DNS lookup failed", detail: error instanceof Error ? error.message : "The DNS-over-HTTPS resolver could not be reached." });
  }
  const fail = evidence.some((item) => item.state === "fail");
  return { id: "dns", label, status: fail ? "fail" : evidence.some((item) => item.state === "warn") ? "warn" : "ok", evidence, summary: fail ? "DNS records indicate a parked or placeholder domain." : "DNS records collected." };
}

export async function checkRdap(context: CheckContext): Promise<CheckResult> {
  const evidence: EvidenceItem[] = [];
  const label = "Domain registration (RDAP)";
  try {
    const data = await getJson<{
      ldhName?: string;
      events?: Array<{ eventAction?: string; eventDate?: string }>;
      nameservers?: Array<{ ldhName?: string }>;
      entities?: Array<{ vcardArray?: unknown[]; roles?: string[] }>;
      status?: string[];
    }>(context, `https://rdap.org/domain/${encodeURIComponent(context.root)}`, 10000);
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
    if (!registration) evidence.push({ id: "rdap.none", checkId: "rdap", state: "warn", source: "network", weight: -2, checkedAt: now(), label: "No registration event", detail: "RDAP response did not include a registration event." });
  } catch (error) {
    evidence.push({ id: "rdap.error", checkId: "rdap", state: "error", source: "network", weight: 0, checkedAt: now(), label: "RDAP unavailable", detail: error instanceof Error ? error.message : "The RDAP service could not be reached." });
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

const REVIEW_HINTS: Array<{ domain: string; name: string }> = [
  { domain: "casino.guru", name: "Casino Guru" },
  { domain: "askgamblers.com", name: "AskGamblers" },
  { domain: "trustpilot.com", name: "Trustpilot" },
  { domain: "casinomeister.com", name: "CasinoMeister" },
  { domain: "lcb.org", name: "LCB" },
  { domain: "wizardofodds.com", name: "Wizard of Odds" },
  { domain: "reddit.com", name: "Reddit" },
  { domain: "casino.org", name: "Casino.org" }
];

export async function checkReputation(context: CheckContext): Promise<CheckResult> {
  const evidence: EvidenceItem[] = [];
  const label = "Independent reputation";
  const searchUrl = `https://www.bing.com/search?q=${encodeURIComponent(`"${context.root}" casino reviews`)}`;
  try {
    const response = await context.fetcher(`https://r.jina.ai/http://www.bing.com/search?q=${encodeURIComponent(`"${context.root}" casino reviews`)}`, { signal: context.signal, headers: { Accept: "text/plain" } });
    if (!response.ok) throw new Error(`Search reader HTTP ${response.status}`);
    const text = (await response.text()).slice(0, 200_000).toLowerCase();
    const found = REVIEW_HINTS.filter((source) => text.includes(source.domain));
    const mentions = (text.match(new RegExp(context.root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g")) ?? []).length;
    if (found.length) {
      evidence.push({
        id: "reputation.found", checkId: "reputation", state: "info", source: "independent", weight: Math.min(4, found.length) * 3, sourceUrl: searchUrl, checkedAt: now(),
        label: "Recognised independent review coverage",
        detail: `Search results for the exact domain reference ${found.length} recognised independent source${found.length === 1 ? "" : "s"}: ${found.map((source) => source.name).join(", ")}. Coverage is supporting evidence; review sites can be gamed and do not verify licensing.`
      });
    } else if (mentions > 0) {
      evidence.push({ id: "reputation.thin", checkId: "reputation", state: "info", source: "independent", weight: 1, sourceUrl: searchUrl, checkedAt: now(), label: "Thin independent review footprint", detail: `The domain is mentioned in search results, but none of the recognised independent review sources appeared on the first page. This is weak negative context only.` });
    } else {
      evidence.push({ id: "reputation.none", checkId: "reputation", state: "info", source: "independent", weight: -1, sourceUrl: searchUrl, checkedAt: now(), label: "No independent review footprint found", detail: "Search coverage varies heavily by market and language; absence is not evidence of fraud." });
    }
  } catch (error) {
    evidence.push({ id: "reputation.error", checkId: "reputation", state: "error", source: "independent", weight: 0, checkedAt: now(), label: "Reputation search unavailable", detail: error instanceof Error ? error.message : "The public search reader could not be reached." });
  }
  return { id: "reputation", label, status: "info", evidence, summary: "Independent reputation context collected." };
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
  if (!mentionsRegulator) {
    evidence.push({ ...structuralEvidence("publisher.nolicence", "No licence disclosure detected on the page", "A casino that does not name any regulator, licence number or legal entity on its public pages gives you nothing to verify. This is context, not proof of fraud.", -4, "publisher") });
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
/* 8. Game / provider provenance                                     */
/* ------------------------------------------------------------------ */

export interface GameClaim { title?: string; provider?: string }

export function checkGame(context: CheckContext, claim: GameClaim): CheckResult {
  const evidence: EvidenceItem[] = [];
  const label = "Game identity and provider";
  const title = (claim.title ?? "").trim();
  if (!title) return { id: "game", label, status: "skipped", evidence, summary: "No slot page was submitted." };
  const provider = (claim.provider ?? "").trim();
  if (provider) {
    evidence.push({ ...structuralEvidence("game.provider", "Game provider referenced by the page", `The page references ${provider}. That is a publisher-side clue; it is not a signed game binary check.`, 4, "game") });
  }
  if (/demo|free play|fun mode/i.test(title)) {
    evidence.push({ ...structuralEvidence("game.demo", "Demo-mode page", "The URL describes a demo or free-play page. Demo pages are usually hosted by the provider or a legitimate operator.", 0, "game") });
  }
  return { id: "game", label, status: "info", evidence, summary: "Game-page context collected." };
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
