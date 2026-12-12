/**
 * Regulator registry model.
 *
 * Every record in this dataset is derived from a primary source published by a
 * gambling regulator. The dataset is refreshed by scripts/sync-registers.mjs.
 * A missing record never proves fraud; it only means that the consulted
 * registers do not cover that market or that domain.
 */

export type LicenceStatusKind = "active" | "conditional" | "expired" | "adverse" | "unknown";

export interface LicenceRecord {
  id: string;
  regulator: string;
  regulatorName: string;
  jurisdiction: string;
  licensee: string;
  tradingNames?: string[];
  licenceNumber: string;
  licenceType?: string;
  activities?: string[];
  status: LicenceStatusKind;
  statusDetail?: string;
  issued?: string;
  expires?: string;
  domains: string[];
  sourceUrl: string;
  checkedAt?: string;
}

export interface RegulatorInfo {
  code: string;
  name: string;
  jurisdiction: string;
  coverage: string;
  sourceUrl: string;
  licenceCount: number;
  syncedAt?: string;
  status: "synced" | "partial" | "unavailable" | "manual";
  note?: string;
}

export interface RegistryWarning {
  domain?: string;
  licenceNumber?: string;
  licensee?: string;
  regulator: string;
  regulatorName: string;
  reason: string;
  sourceUrl: string;
  date?: string;
}

export interface RegistryDataset {
  version: number;
  generatedAt?: string;
  licences: LicenceRecord[];
  regulators: RegulatorInfo[];
  warnings: RegistryWarning[];
}

export const EMPTY_REGISTRY: RegistryDataset = { version: 2, licences: [], regulators: [], warnings: [] };

export interface RegistryIndex {
  byDomain: Map<string, LicenceRecord[]>;
  byLicenceNumber: Map<string, LicenceRecord[]>;
  byLicensee: Map<string, LicenceRecord[]>;
  /** Single-token brand names (trading names and licensed domains) for search-engine style matching. */
  byBrand: Map<string, LicenceRecord[]>;
  domains: string[];
}

/** Words that never identify an operator on their own. */
export const GENERIC_DOMAIN_WORDS = new Set([
  "casino", "bet", "bets", "betting", "slots", "slot", "poker", "games", "game", "play", "win",
  "wins", "lucky", "spin", "spins", "vegas", "online", "royal", "club", "grand", "star", "stars",
  "gold", "super", "mega", "best", "live", "777", "888", "world", "zone", "king", "queen", "luck",
  "casinos", "gaming", "sport", "sports", "lottery", "lotto", "bingo", "mobile", "table", "jackpot"
]);

const COUNTRY_SUFFIXES = new Set([
  "co.uk", "org.uk", "me.uk", "ltd.uk", "plc.uk", "com.au", "net.au", "org.au", "co.nz",
  "co.za", "com.br", "com.mx", "com.ar", "com.co", "com.sg", "com.hk", "com.tw", "co.jp",
  "co.kr", "com.tr", "com.ua", "com.pl", "co.il", "com.my", "com.ph", "co.th", "co.id",
  "com.vn", "com.ng", "co.ke", "com.eg", "co.ae", "com.sa",
  "bet.br", "bet.ar", "bet.mx", "bet.co", "bet.pe", "bet.cl", "bet.pt", "bet.ng", "bet.ke",
  "com.gh", "com.uy", "com.py", "com.ec", "com.bo", "com.do", "com.gt", "com.pa", "com.ve",
  "co.ao", "co.mz", "com.na", "com.bd", "com.np", "com.pk", "com.lk", "com.tw", "com.kh", "com.mm"
]);

/**
 * Licence numbers are identifiers, not hosts: `OGL/2024/1451/0918` must not be run
 * through host normalisation (that truncates at the first slash and every CGA licence
 * would collapse to "ogl").
 */
export function normalizeLicence(value: string): string {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function normalizeHost(value: string): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^[^@/]+@/, "")
    .split(/[/?#]/)[0]
    .replace(/:\d+$/, "")
    .replace(/^www\./, "")
    .replace(/\.$/, "");
}

export function registrableDomain(hostname: string): string {
  const labels = normalizeHost(hostname).split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const suffix = labels.slice(-2).join(".");
  return COUNTRY_SUFFIXES.has(suffix) ? labels.slice(-3).join(".") : labels.slice(-2).join(".");
}

/**
 * Compares names independently of case, spacing, punctuation and diacritics so
 * "Aktör" matches "aktor" and "Curaçao" matches "curacao".
 */
const cleanName = (value: string) => String(value ?? "")
  .normalize("NFD")
  .replace(/[\u0300-\u036f]/g, "")
  .toLowerCase()
  .replace(/[^a-z0-9]/g, "");

export function buildIndex(dataset: RegistryDataset): RegistryIndex {
  const byDomain = new Map<string, LicenceRecord[]>();
  const byLicenceNumber = new Map<string, LicenceRecord[]>();
  const byLicensee = new Map<string, LicenceRecord[]>();
  const byBrand = new Map<string, LicenceRecord[]>();
  const domains = new Set<string>();
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  for (const licence of dataset.licences) {
    for (const raw of licence.domains ?? []) {
      const domain = normalizeHost(raw);
      if (!domain || !domain.includes(".")) continue;
      domains.add(domain);
      push(byDomain, domain, licence);
      push(byDomain, registrableDomain(domain), licence);
    }
    if (licence.licenceNumber) push(byLicenceNumber, cleanName(licence.licenceNumber), licence);
    if (licence.licensee) push(byLicensee, cleanName(licence.licensee), licence);
    for (const trading of licence.tradingNames ?? []) {
      push(byLicensee, cleanName(trading), licence);
      for (const token of String(trading).split(/[^A-Za-z0-9]+/)) {
        if (token.length >= 4) push(byBrand, token.toLowerCase(), licence);
      }
    }
    // Licensed domains carry the operator's brand: stake.com => "stake".
    for (const domain of licence.domains ?? []) {
      const core = registrableDomain(domain).split(".")[0];
      if (core && core.length >= 4 && !GENERIC_DOMAIN_WORDS.has(core)) push(byBrand, core, licence);
    }
  }
  return { byDomain, byLicenceNumber, byLicensee, byBrand, domains: [...domains].sort() };
}

export function evaluateStatus(licence: Pick<LicenceRecord, "status" | "expires" | "statusDetail">, now = Date.now()): { kind: LicenceStatusKind; detail?: string } {
  const expiresAt = licence.expires ? Date.parse(licence.expires) : Number.NaN;
  const expiryPassed = Number.isFinite(expiresAt) && expiresAt < now;
  switch (licence.status) {
    case "adverse":
      return { kind: "adverse" };
    case "expired":
      return { kind: "expired" };
    case "conditional":
      // A conditional/assessment licence keeps its association with the domain even when
      // the provisional date passes: the regulator has not published a lapse, only an
      // unfinished assessment. Surface the date via `detail` instead of downgrading.
      return { kind: "conditional", detail: licence.statusDetail };
    case "active":
      return expiryPassed
        ? { kind: "expired", detail: `The register date on file passed on ${licence.expires}.` }
        : { kind: "active" };
    default:
      return { kind: "unknown" };
  }
}

/** Regulatory rigour affects how much weight a licence match carries, not whether it counts. */
export function regulatorTier(code: string): 1 | 2 {
  // Kahnawà:ke sits in tier two on purpose: the Commission's permit table is public
  // and domain-specific, but the jurisdiction is offshore and its oversight is
  // lighter than a national regulator's. A match still counts, with less weight.
  const tierOne = new Set(["UKGC", "MGA", "GGL", "KSA", "AGCO", "GRAI", "GIB", "IOM", "SPELINSPEKTIONEN", "AGCC", "DK", "NJ", "PA", "MI", "WV", "CT"]);
  return tierOne.has(code.toUpperCase()) ? 1 : 2;
}

/**
 * How well a licence's approved-domain list covers the scanned address.
 * `exact`  - the register publishes the registrable domain (or the very host) being scanned.
 * `subdomain` - the register publishes a wider domain that contains the scanned one.
 * `none` - unrelated.
 * The page hostname is reduced to its registrable root first, otherwise `www.leovegas.se`
 * would not match a register entry for `leovegas.se`.
 */
export function licenceDomainCoverage(licence: LicenceRecord, root: string, host: string): "exact" | "subdomain" | "none" {
  const rootHost = normalizeHost(root) || registrableDomain(normalizeHost(host));
  const currentHost = normalizeHost(host);
  const currentRoot = registrableDomain(currentHost);
  const listed = (licence.domains ?? []).map((domain) => normalizeHost(domain)).filter(Boolean);
  if (listed.includes(currentHost) || listed.includes(currentRoot) || listed.includes(rootHost)) return "exact";
  if (listed.some((domain) => currentRoot.endsWith(`.${registrableDomain(domain)}`))) return "subdomain";
  return "none";
}

export function findLicencesForDomain(index: RegistryIndex, domain: string): LicenceRecord[] {
  const normalized = normalizeHost(domain);
  const root = registrableDomain(normalized);
  const seen = new Set<string>();
  const results: LicenceRecord[] = [];
  for (const key of [normalized, root]) {
    for (const licence of index.byDomain.get(key) ?? []) {
      if (seen.has(licence.id)) continue;
      seen.add(licence.id);
      results.push(licence);
    }
  }
  return results;
}

export function findLicenceByNumber(index: RegistryIndex, number: string): LicenceRecord[] {
  const key = cleanName(number);
  if (key.length < 4) return [];
  const exact = index.byLicenceNumber.get(key);
  if (exact?.length) return exact;
  // Partial match: registers sometimes pad licence numbers with prefixes/suffixes.
  const partial: LicenceRecord[] = [];
  for (const [candidate, records] of index.byLicenceNumber) {
    if (candidate.length >= 6 && (candidate.includes(key) || key.includes(candidate))) partial.push(...records);
  }
  return partial.slice(0, 8);
}

/**
 * Brand search: the domain itself ("stake.com" -> stake) or a brand name read from the
 * page is matched against licensed trading names and licensed domain cores. This is how
 * `stake.com` resolves to its Curaçao licence even though the register row publishes the
 * legal entity only.
 */
export function findLicencesForBrand(index: RegistryIndex, brand: string, limit = 6): LicenceRecord[] {
  const key = cleanName(brand);
  if (key.length < 4 || GENERIC_DOMAIN_WORDS.has(brand.toLowerCase())) return [];
  const results: LicenceRecord[] = [];
  const seen = new Set<string>();
  const collect = (records: LicenceRecord[] | undefined) => {
    for (const record of records ?? []) {
      if (seen.has(record.id) || results.length >= limit) continue;
      seen.add(record.id);
      results.push(record);
    }
  };
  collect(index.byBrand.get(brand.toLowerCase()));
  collect(index.byLicensee.get(key));
  return results;
}

export function findLicencesForEntity(index: RegistryIndex, entity: string): LicenceRecord[] {
  const key = cleanName(entity);
  if (key.length < 5) return [];
  return [...(index.byLicensee.get(key) ?? [])];
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  return 1 - editDistance(a, b) / Math.max(a.length, b.length);
}

export interface LookalikeHit {
  candidate: string;
  licensedDomain: string;
  reason: "typosquat" | "brand-combination" | "homoglyph";
  score: number;
}

const HOMOGLYPHS: Record<string, string> = { "0": "o", "1": "l", "3": "e", "4": "a", "5": "s", "7": "t", "$": "s", "@": "a" };
const deHomoglyph = (value: string) => value.replace(/[013457$@]/g, (char) => HOMOGLYPHS[char] ?? char);

/** Finds registered brand domains that a submitted hostname tries to imitate. */
const RESERVED_TLDS = /\.(?:example|test|invalid|localhost|local|internal|onion)$/i;

export function findLookalikes(hostname: string, index: RegistryIndex, limit = 3): LookalikeHit[] {
  const host = normalizeHost(hostname);
  // RFC 2606 / documentation and internal namespaces can never imitate a real brand.
  if (RESERVED_TLDS.test(host)) return [];
  const root = registrableDomain(host);
  const hostCore = root.split(".")[0];
  if (!hostCore || hostCore.length < 4) return [];
  const candidates: LookalikeHit[] = [];
  for (const licensedDomain of index.domains) {
    const licensedRoot = registrableDomain(licensedDomain);
    if (licensedRoot === root) continue;
    const licensedCore = licensedRoot.split(".")[0];
    if (!licensedCore || licensedCore.length < 4) continue;
    // Same brand on a different country TLD (betmgm.nl vs betmgm.co.uk) is not
    // impersonation: the operator simply publishes market-specific domains.
    if (licensedCore === hostCore) continue;
    if (root.includes(licensedCore) && licensedCore.length >= 4) {
      candidates.push({ candidate: root, licensedDomain: licensedRoot, reason: "brand-combination", score: 0.9 });
      continue;
    }
    const likeness = Math.max(similarity(root, licensedRoot), similarity(deHomoglyph(hostCore), licensedCore));
    if (likeness >= 0.86) {
      candidates.push({
        candidate: root,
        licensedDomain: licensedRoot,
        reason: likeness === similarity(deHomoglyph(hostCore), licensedCore) && hostCore !== deHomoglyph(hostCore) ? "homoglyph" : "typosquat",
        score: likeness
      });
    }
  }
  const unique = new Map<string, LookalikeHit>();
  for (const hit of candidates.sort((a, b) => b.score - a.score)) {
    if (!unique.has(hit.licensedDomain)) unique.set(hit.licensedDomain, hit);
  }
  return [...unique.values()].slice(0, limit);
}

/** Validation for operator-supplied JSON snapshots in the legacy v1 shape. */
export interface LegacyOperatorInput {
  name: string;
  tradingNames?: string[];
  domains: string[];
  licenseNumber: string;
  regulator: string;
  status: "active" | "suspended" | "revoked" | "unknown";
  sourceUrl: string;
  jurisdiction?: string;
  permittedActivities?: string[];
  checkedAt?: string;
  statusDetail?: string;
}

export function licenceFromLegacy(operator: LegacyOperatorInput, indexKey: string): LicenceRecord {
  const status: LicenceStatusKind = operator.status === "active" ? "active" : operator.status === "unknown" ? "unknown" : "adverse";
  return {
    id: `import:${indexKey}`,
    regulator: operator.regulator,
    regulatorName: operator.regulator,
    jurisdiction: operator.jurisdiction ?? "Unknown",
    licensee: operator.name,
    tradingNames: operator.tradingNames,
    licenceNumber: operator.licenseNumber,
    activities: operator.permittedActivities,
    status,
    statusDetail: operator.statusDetail,
    domains: operator.domains.map(normalizeHost).filter(Boolean),
    sourceUrl: operator.sourceUrl,
    checkedAt: operator.checkedAt
  };
}

export function validateRegistry(value: unknown): RegistryDataset {
  if (!value || typeof value !== "object") throw new Error("Registry file must be a JSON object.");
  const data = value as Record<string, unknown>;
  if (!Array.isArray(data.licences)) throw new Error("Registry file must contain a licences[] array.");
  if (data.licences.length > 60_000) throw new Error("Registry file is unexpectedly large.");
  const safeUrl = (input: unknown) => {
    if (typeof input !== "string") return undefined;
    try { return new URL(input).protocol === "https:" ? input : undefined; } catch { return undefined; }
  };
  const licences: LicenceRecord[] = [];
  for (const [position, entry] of data.licences.entries()) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const sourceUrl = safeUrl(row.sourceUrl);
    if (typeof row.licensee !== "string" || typeof row.regulator !== "string" || !sourceUrl) continue;
    const domains = Array.isArray(row.domains)
      ? row.domains.filter((domain): domain is string => typeof domain === "string").map(normalizeHost).filter((domain) => domain.includes("."))
      : [];
    const status = ["active", "conditional", "expired", "adverse", "unknown"].includes(String(row.status))
      ? (row.status as LicenceStatusKind)
      : "unknown";
    licences.push({
      id: typeof row.id === "string" && row.id ? row.id : `row:${position}`,
      regulator: row.regulator,
      regulatorName: typeof row.regulatorName === "string" ? row.regulatorName : row.regulator,
      jurisdiction: typeof row.jurisdiction === "string" ? row.jurisdiction : "Unknown",
      licensee: row.licensee,
      tradingNames: Array.isArray(row.tradingNames) ? row.tradingNames.filter((name): name is string => typeof name === "string") : undefined,
      licenceNumber: typeof row.licenceNumber === "string" ? row.licenceNumber : "",
      licenceType: typeof row.licenceType === "string" ? row.licenceType : undefined,
      activities: Array.isArray(row.activities) ? row.activities.filter((item): item is string => typeof item === "string") : undefined,
      status,
      statusDetail: typeof row.statusDetail === "string" ? row.statusDetail : undefined,
      issued: typeof row.issued === "string" ? row.issued : undefined,
      expires: typeof row.expires === "string" ? row.expires : undefined,
      domains,
      sourceUrl,
      checkedAt: typeof row.checkedAt === "string" ? row.checkedAt : undefined
    });
  }
  const warnings: RegistryWarning[] = Array.isArray(data.warnings)
    ? data.warnings.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const row = entry as Record<string, unknown>;
      const sourceUrl = safeUrl(row.sourceUrl);
      if (typeof row.regulator !== "string" || typeof row.reason !== "string" || !sourceUrl) return [];
      return [{
        domain: typeof row.domain === "string" ? normalizeHost(row.domain) : undefined,
        licenceNumber: typeof row.licenceNumber === "string" ? row.licenceNumber : undefined,
        licensee: typeof row.licensee === "string" ? row.licensee : undefined,
        regulator: row.regulator,
        regulatorName: typeof row.regulatorName === "string" ? row.regulatorName : row.regulator,
        reason: row.reason,
        sourceUrl,
        date: typeof row.date === "string" ? row.date : undefined
      }];
    }).slice(0, 20_000)
    : [];
  const regulators: RegulatorInfo[] = Array.isArray(data.regulators)
    ? data.regulators.flatMap((entry) => {
      if (!entry || typeof entry !== "object") return [];
      const row = entry as Record<string, unknown>;
      const sourceUrl = safeUrl(row.sourceUrl);
      if (typeof row.code !== "string" || typeof row.name !== "string" || !sourceUrl) return [];
      return [{
        code: row.code,
        name: row.name,
        jurisdiction: typeof row.jurisdiction === "string" ? row.jurisdiction : row.code,
        coverage: typeof row.coverage === "string" ? row.coverage : "",
        sourceUrl,
        licenceCount: typeof row.licenceCount === "number" ? row.licenceCount : 0,
        syncedAt: typeof row.syncedAt === "string" ? row.syncedAt : undefined,
        status: ["synced", "partial", "unavailable", "manual"].includes(String(row.status)) ? (row.status as RegulatorInfo["status"]) : "manual",
        note: typeof row.note === "string" ? row.note : undefined
      }];
    })
    : [];
  return {
    version: 2,
    generatedAt: typeof data.generatedAt === "string" ? data.generatedAt : undefined,
    licences,
    regulators,
    warnings
  };
}
