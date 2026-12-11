import {
  EMPTY_REGISTRY,
  buildIndex,
  evaluateStatus,
  licenceDomainCoverage,
  findLicencesForDomain,
  findLookalikes,
  normalizeHost,
  registrableDomain,
  regulatorTier,
  type LicenceRecord,
  type RegistryDataset,
  type RegistryIndex
} from "./registry";
import {
  checkClaimedEntity,
  checkClaimedLicenceNumber,
  checkCoverage,
  checkDns,
  checkGame,
  checkInfrastructure,
  checkLicence,
  checkPopularity,
  checkPublisherClaims,
  checkRdap,
  checkReputation,
  checkStructure,
  checkTransport,
  checkWarnings,
  type CheckContext,
  type CheckResult,
  type CheckState,
  type EvidenceItem
} from "./checks";
import { readPage, type PageRead } from "./page-reader";

export type ScanVerdict = "licensed" | "licensed-flags" | "unverified" | "high-risk";

export interface ScanReport {
  url: string;
  hostname: string;
  root: string;
  verdict: ScanVerdict;
  headline: string;
  summary: string;
  score: number;
  confidence: number;
  checks: CheckResult[];
  evidence: EvidenceItem[];
  licenceMatches: LicenceRecord[];
  page?: PageRead;
  registryGeneratedAt?: string;
  regulatorsChecked: number;
  recordsChecked: number;
  finishedAt: string;
}

export interface ScanOptions {
  url: string;
  registry?: RegistryDataset;
  fetcher?: typeof fetch;
  signal?: AbortSignal;
  onCheck?: (result: CheckResult) => void;
  onCheckStart?: (ids: string[]) => void;
  readPage?: boolean;
}

const HEADLINES: Record<ScanVerdict, string> = {
  licensed: "Licensed and consistent",
  "licensed-flags": "Licence on file — review the flags",
  unverified: "No confirmed licence record found",
  "high-risk": "Serious risk signals"
};

const SUMMARIES: Record<ScanVerdict, string> = {
  licensed: "A regulator register lists this exact domain with a current licence, and no adverse signals were found in the checks below. This is evidence of licensing, not a guarantee of fair play.",
  "licensed-flags": "A regulator record exists for this domain, but its status, dates or other checks leave open questions. Read the flagged evidence and the linked primary source before acting.",
  unverified: "None of the loaded regulator registers lists this exact domain, and no decisive adverse record was found. Many legitimate casinos operate in markets whose registers are not published in bulk, so this is not a fraud finding.",
  "high-risk": "One or more strong adverse signals were found — a regulator warning, an adverse licence status, a parked domain or a lookalike pattern. Verify on the linked primary source."
};

export function scoreEvidence(evidence: EvidenceItem[]): number {
  const positive = evidence.filter((item) => item.weight > 0).reduce((sum, item) => sum + item.weight, 0);
  const negative = evidence.filter((item) => item.weight < 0).reduce((sum, item) => sum + item.weight, 0);
  // Diminishing returns on stacked positives keep one loud signal from gaming the score.
  // The curve is calibrated so a verified regulator record (50-60 points of weight for an
  // active licence plus its domain) lands clearly in the licensed band.
  const positiveScore = 100 * (1 - Math.exp(-positive / 62));
  return Math.max(0, Math.min(100, Math.round(positiveScore + negative)));
}

function decide(base: {
  evidence: EvidenceItem[];
  licenceMatches: LicenceRecord[];
  hostname: string;
  root: string;
  index: RegistryIndex;
}): { verdict: ScanVerdict; score: number } {
  const { evidence, licenceMatches, hostname, root, index } = base;
  const score = scoreEvidence(evidence);
  const matches = licenceMatches.filter((licence) => licenceDomainCoverage(licence, root, hostname) !== "none");
  // A regulator record that names this exact domain is stronger evidence than one that
  // only matches on the brand or the licensee name.
  const exactDomain = matches.some((licence) => licenceDomainCoverage(licence, root, hostname) === "exact");
  // `now` must be threaded through: without it an assessment-in-progress record whose
  // stated expiry has passed is classified as expired instead of conditional.
  const evaluated = matches.map((licence) => evaluateStatus(licence, Date.now()));
  const active = evaluated.some((status) => status.kind === "active");
  const conditional = evaluated.some((status) => status.kind === "conditional");
  // A regulator that publishes an assessment date and keeps the exact domain on file
  // still counts as an authorisation signal, not as a lapse.
  const assessmentOnFile = conditional || matches.some((licence) =>
    Boolean(licence.statusDetail) && licence.status !== "adverse"
  );
  const expired = evaluated.some((status) => status.kind === "expired");
  const adverseStatus = evaluated.some((status) => status.kind === "adverse");
  const warningListed = evidence.some((item) => item.checkId === "warnings" && item.state === "fail");
  const decisiveNegative = evidence.some((item) => item.weight <= -30);
  const lookalike = findLookalikes(hostname, index).length > 0 && !matches.length;
  if (adverseStatus || warningListed || decisiveNegative || (lookalike && score < 45)) {
    return { verdict: "high-risk", score };
  }
  if (active && (score >= 55 || (exactDomain && score >= 50))) return { verdict: "licensed", score };
  if (assessmentOnFile && (score >= 45 || (exactDomain && score >= 40))) return { verdict: "licensed", score };
  if ((active || assessmentOnFile || expired) && score >= 18) return { verdict: "licensed-flags", score };
  if (score >= 32) return { verdict: "licensed-flags", score };
  return { verdict: "unverified", score };
}

export async function runScan(options: ScanOptions): Promise<ScanReport> {
  const raw = options.url.trim();
  const url = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error("The address could not be parsed as a URL."); }
  const hostname = normalizeHost(parsed.hostname);
  const root = registrableDomain(hostname);
  const registry = options.registry ?? EMPTY_REGISTRY;
  const index = buildIndex(registry);
  const now = Date.now();
  const cache = new Map<string, unknown>();
  const context: CheckContext = {
    url: parsed.toString(), hostname, root, now, registry, index,
    signal: options.signal, fetcher: (options.fetcher ?? fetch).bind(globalThis), cache
  };

  const completed: CheckResult[] = [];
  const run = async (result: Promise<CheckResult> | CheckResult) => {
    const resolved = await result;
    completed.push(resolved);
    options.onCheck?.(resolved);
    return resolved;
  };

  const pagePromise = options.readPage === false
    ? Promise.resolve<PageRead | undefined>(undefined)
    : readPage(parsed.toString(), { fetcher: context.fetcher, signal: options.signal });

  const page = await pagePromise;
  if (page) {
    context.page = page.data;
    context.pageEntity = page.legalEntity;
  }

  const syncResults: CheckResult[] = [
    checkStructure(context),
    checkLicence(context),
    checkWarnings(context),
    checkCoverage(context),
    checkClaimedLicenceNumber(url, context, page?.licenceNumber),
    checkClaimedEntity(context, page?.legalEntity),
    checkInfrastructure(context),
    checkPublisherClaims(context),
    checkGame(context, { title: page?.gameTitle, provider: page?.providerName })
  ];
  for (const result of syncResults) await run(result);

  const networkChecks: Array<Promise<CheckResult>> = [
    checkDns(context),
    checkRdap(context),
    checkTransport(context),
    checkPopularity(context),
    checkReputation(context)
  ];
  options.onCheckStart?.(["dns", "rdap", "transport", "popularity", "reputation"]);
  for (const result of await Promise.allSettled(networkChecks)) {
    if (result.status === "fulfilled") await run(result.value);
    else await run({ id: "network", label: "Network check", status: "error" as CheckState, evidence: [], summary: result.reason instanceof Error ? result.reason.message : "Network check failed." });
  }

  completed.sort((a, b) => {
    const order = ["licence", "warnings", "claim", "entity", "structure", "dns", "rdap", "popularity", "reputation", "publisher", "game", "infra", "coverage", "transport"];
    return order.indexOf(a.id) - order.indexOf(b.id);
  });
  const evidence = completed.flatMap((result) => result.evidence);
  const licenceMatches = findLicencesForDomain(index, root);
  const regulators = registry.regulators.filter((regulator) => regulator.status === "synced");
  const recordsChecked = regulators.reduce((sum, regulator) => sum + regulator.licenceCount, 0);
  const base = {
    url: parsed.toString(), hostname, root, checks: completed, evidence, licenceMatches,
    page: page ?? undefined, registryGeneratedAt: registry.generatedAt,
    regulatorsChecked: regulators.length, recordsChecked, finishedAt: new Date().toISOString()
  };
  const { verdict, score } = decide({ evidence, licenceMatches, hostname, root, index });
  const successful = completed.filter((check) => check.status !== "error" && check.status !== "skipped").length;
  const confidence = Math.min(95, Math.round(
    30 +
    (licenceMatches.length ? 25 : 0) +
    (page && page.data.method !== "none" ? 12 : 0) +
    (completed.some((check) => check.id === "rdap" && check.status !== "error") ? 8 : 0) +
    (completed.some((check) => check.id === "dns" && check.status !== "error") ? 5 : 0) +
    (completed.some((check) => check.id === "reputation" && check.status !== "error") ? 5 : 0) +
    Math.min(10, recordsChecked > 0 ? 10 : 0) +
    Math.max(0, successful - 6)
  ));
  return { ...base, verdict, headline: HEADLINES[verdict], summary: SUMMARIES[verdict], score, confidence };
}

export { regulatorTier };
