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
  checkArchive,
  checkCatalog,
  checkClaimedEntity,
  checkClaimedLicenceNumber,
  checkCoverage,
  checkDns,
  checkGame,
  checkInfrastructure,
  checkLicence,
  checkPopularity,
  checkPublisherClaims,
  checkProfile,
  checkRdap,
  checkReputation,
  checkStructure,
  checkThreats,
  checkTransport,
  getJson,
  checkWarnings,
  analyseArchive,
  collectThreats,
  findCatalogEntry,
  type ArchiveSummary,
  type CatalogDataset,
  type ThreatSummary,
  type WaybackResponse,
  type CheckContext,
  type CheckResult,
  type CheckState,
  type EvidenceItem
} from "./checks";
import { readPage, type PageRead } from "./page-reader";
import { parseSlotUrl, type SlotHint } from "./slots";
import { collectReputation, collectReputationViaReader, reputationFromRelay, summariseReputation, type ReputationSummary, type ReviewDataset } from "./reputation";
import { fetchRelay, DEFAULT_RELAY_URL } from "./network";
import type { RelayData } from "./checks";

/**
 * User-facing verdicts answer one question: is this the real casino or not?
 * `real`  - multiple independent signals agree the brand exists and is licensed.
 * `fake`  - confirmed adverse evidence (enforcement, scam warning, impersonation).
 * `caution` - real but flagged: a licence with caveats, or mixed review signals.
 * `unverified` - reserved for scans where every signal was genuinely empty or
 *                unreachable; it is never used just because one source failed.
 */
export type ScanVerdict = "real" | "caution" | "unverified" | "fake";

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
  /** Plain-language explanation of how the score was built, for the report UI. */
  explanation: ScoreExplanation;
  licenceMatches: LicenceRecord[];
  /** Shape parsed from the submitted URL: home page, slot page, or sub-page. */
  slot: SlotHint;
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
  /** CI-collected review snapshot, loaded by the app alongside the registry. */
  reviews?: ReviewDataset;
  /** Public casino catalogue snapshot (casino.ru and friends), discovery only. */
  catalog?: CatalogDataset;
  /** Fetcher for the optional relay, so tests can inject a recorded payload. */
  relayFetcher?: typeof fetch;
  /** Override the relay endpoint (self-hosted relay, staging, tests). */
  relayUrl?: string;
  /**
   * Set false to skip the server-side relay and run browser-only checks (tests,
   * offline use, and the fallback path when the relay is unavailable).
   */
  useRelay?: boolean;
}

/**
 * The exact check ids a scan will publish, in order. The UI uses this list to
 * size its single-line progress indicator: a counter without a known total is
 * what makes a scan feel slow, so the total is announced before the first result.
 */
const EARLY_CHECKS = ["structure", "licence", "warnings", "coverage", "infra"];
const PAGE_CHECKS = ["catalog", "claim", "entity", "publisher", "game", "profile"];
const NETWORK_CHECKS = ["dns", "rdap", "transport", "popularity", "reputation", "archive", "threat"];
export const SCAN_CHECK_IDS = [...EARLY_CHECKS, ...PAGE_CHECKS, ...NETWORK_CHECKS];

const HEADLINES: Record<ScanVerdict, string> = {
  real: "Real operator — licensed and corroborated",
  caution: "Real brand, but read the flags",
  unverified: "Not enough public data to judge",
  fake: "Fake or unsafe signals found"
};

const SUMMARIES: Record<ScanVerdict, string> = {
  real: "Several independent sources agree: a regulator lists this brand, its history is consistent with a real business, and nothing adverse was found. Licensing is evidence of authorisation, not a guarantee of fair payouts.",
  caution: "The brand exists, but at least one check needs a human look: a licence with an unusual status, mixed review sentiment, or supporting signals that do not fully agree. Open the flagged evidence and the linked primary sources.",
  unverified: "Most of the checks returned nothing usable — no register record, no review or news footprint, no archive history, and the network checks were blocked or unavailable. That is a gap in public data, not proof that the casino is fake. Re-run from a different network or check the regulator portal directly.",
  fake: "Strong adverse evidence was found — an enforcement or warning record, a threat-feed listing, scam coverage naming this domain, a game URL that attributes a famous title to a studio that does not exist, or a lookalike pattern imitating a licensed brand. Open the linked primary sources before submitting any personal data."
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

/**
 * Why the number is what it is.
 *
 * A score alone invites the fair question "25 out of 100 — so is it a scam?".
 * This turns the same evidence into three readable lists: what lifted the score,
 * what could not be checked (and therefore neither helped nor hurt), and what a
 * higher score would require. The UI shows it under the score, so a cautious
 * result explains itself instead of looking like a defect.
 */
export interface ScoreExplanation {
  /** Sum of positive weights before the diminishing-returns curve. */
  positiveWeight: number;
  negativeWeight: number;
  lifted: Array<{ label: string; weight: number; checkId: string }>;
  unresolved: Array<{ label: string; reason: string; checkId: string }>;
  /** Checks that could not run at all, by display label. */
  missing: string[];
  /** The single most valuable thing that would raise the score. */
  nextStep?: string;
}

/** One short, honest reason per unresolved item — "nothing usable" repeated five times is noise. */
function reasonFor(item: EvidenceItem): string {
  if (item.id.startsWith("catalog.none")) return "Not in the review catalogue";
  if (item.id.startsWith("licence")) return "No register lists this exact domain";
  if (item.id.startsWith("claim.number")) return item.label.includes("do not sync") ? "Licence register not published" : "Licence number not in a synced register";
  if (item.id.startsWith("claim")) return "Page did not state a licence";
  if (item.id.startsWith("entity")) return "No company name found on the page";
  if (item.id.startsWith("archive")) return "No web-archive history";
  if (item.id.startsWith("reputation")) return "Review sites unreachable from this network";
  if (item.id.startsWith("threat")) return "Abuse feeds unreachable from this network";
  if (item.id.startsWith("archive")) return "No web-archive history";
  if (item.id.startsWith("popularity")) return "No popularity ranking entry";
  if (item.id.startsWith("game")) return "No slot page was submitted";
  if (item.id.startsWith("publisher")) return "Page had no licence claim to verify";
  return "No usable answer from this source";
}

export function explainScore(evidence: EvidenceItem[], checks: CheckResult[]): ScoreExplanation {
  const positiveWeight = evidence.filter((item) => item.weight > 0).reduce((sum, item) => sum + item.weight, 0);
  const negativeWeight = evidence.filter((item) => item.weight < 0).reduce((sum, item) => sum + item.weight, 0);
  const lifted = evidence
    .filter((item) => item.weight > 0)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 5)
    .map((item) => ({ label: item.label, weight: item.weight, checkId: item.checkId }));
  // Zero-weight items that are really "we have no data", not "nothing to report".
  // Only reasons that genuinely explain a missing signal. A page with no slot URL
  // submitted, or no licence claim to check, is not a gap in the evidence — the
  // user simply did not ask that question — so those rows would be noise.
  const NOISY_GAPS = /^(game|claim|entity)$/;
  const seenReasons = new Set<string>();
  const unresolved = evidence
    .filter((item) => item.weight === 0 && !NOISY_GAPS.test(item.checkId))
    .filter((item) => item.id !== "claim.number")
    .map((item) => ({ label: item.label, reason: reasonFor(item), checkId: item.checkId }))
    .filter((item) => {
      if (item.reason === "No usable answer from this source") return false;
      if (seenReasons.has(item.reason)) return false;
      seenReasons.add(item.reason);
      return true;
    })
    .slice(0, 4);
  const missing = checks
    .filter((check) => check.status === "skipped" || check.status === "error")
    .map((check) => check.label);
  const hasLicence = evidence.some((item) => item.checkId === "licence" && item.weight > 0);
  // Once the scan has found adverse evidence, "get a licence record" is not the
  // useful next step — the user needs to know how to check the claim themselves.
  const adverse = evidence.some((item) => item.checkId === "warnings" && item.state === "fail")
    || evidence.some((item) => item.checkId === "threat" && item.state === "fail")
    || evidence.some((item) => item.id === "profile.clone")
    || evidence.some((item) => item.checkId === "reputation" && item.weight <= -20);
  const hasCatalog = evidence.some((item) => item.checkId === "catalog" && item.state === "ok");
  const hasReviews = evidence.some((item) => item.checkId === "reputation" && item.weight > 0);
  const nextStep = adverse
    ? "Open the flagged sources above before depositing anything: if a regulator or the studio behind the game does not list this operator, the “winnings” are only numbers on someone else's server."
    : hasLicence
      ? hasReviews ? undefined : "A public review profile (Trustpilot, Casino Guru or the review catalogue) would add the strongest remaining evidence."
      : hasCatalog
        ? "A regulator record for the exact domain is the one thing that lifts this from “known brand” to “licensed”."
        : "A regulator record, a catalogue review, or any independent review profile would move this out of the low-evidence band.";

  return { positiveWeight, negativeWeight, lifted, unresolved, missing, nextStep };
}

interface DecideInput {
  evidence: EvidenceItem[];
  licenceMatches: LicenceRecord[];
  hostname: string;
  root: string;
  index: RegistryIndex;
}

interface DecideOutput {
  verdict: ScanVerdict;
  score: number;
  signals: number;
  adverse: boolean;
}

/**
 * Combines evidence into a verdict.
 *
 * The important change over the previous model: a verdict is no longer gated on a
 * single knife-edge score threshold. Independent signal families are counted, so a
 * popular casino with a licence, years of archive history, a clean threat scan and
 * review coverage resolves to `real` even when one source is unreachable, while a
 * bare domain with nothing on it is honestly reported as `unverified` instead of
 * being given a meaningless score.
 */
function decide(base: DecideInput): DecideOutput {
  const { evidence, licenceMatches, hostname, root, index } = base;
  const score = scoreEvidence(evidence);
  const matches = licenceMatches.filter((licence) => licenceDomainCoverage(licence, root, hostname) !== "none");
  const evaluated = matches.map((licence) => evaluateStatus(licence, Date.now()));
  const active = evaluated.some((status) => status.kind === "active");
  const conditional = evaluated.some((status) => status.kind === "conditional");
  const exactDomain = matches.some((licence) => licenceDomainCoverage(licence, root, hostname) === "exact");
  const assessmentOnFile = conditional || matches.some((licence) => Boolean(licence.statusDetail) && licence.status !== "adverse");
  const expired = evaluated.some((status) => status.kind === "expired");

  const warningListed = evidence.some((item) => item.checkId === "warnings" && item.state === "fail");
  const adverseStatus = evaluated.some((status) => status.kind === "adverse");
  const decisiveNegative = evidence.some((item) => item.weight <= -30);
  const threatListed = evidence.some((item) => item.checkId === "threat" && item.state === "fail");
  const scamWarning = evidence.some((item) => item.id === "review.scamwarning");
  const lookalike = findLookalikes(hostname, index).length > 0 && !matches.length;

  // A slot URL with no studio record and no licence is the clone shape. It is
  // decisive on its own: the user explicitly asked "is this game real?", and the
  // answer is "nobody can vouch for it".
  const unvouchedGame = evidence.some((item) => item.id === "game.studio.unknown" || item.id === "game.mismatch")
    && !matches.length
    && !active;
  // Documented scam coverage is named evidence, not a low score. When review or
  // news sources name this exact brand as a scam, the verdict follows the sources.
  //
  // "Negative review themes" is deliberately excluded: a live scan of stake.com —
  // a licensed operator with 12k reviews and Trustpilot 78/100 — produced that
  // item at weight -22 and flipped the whole verdict to fake. Withdrawal
  // complaints are normal for any large casino and are already priced into the
  // score. Only an explicit scam warning, a fake/blacklist claim or a scam-labelled
  // headline is decisive.
  const decisiveReputation = (item: { id: string; weight: number; label: string }) =>
    item.id === "review.scamwarning" ||
    /scam|fraud|blacklist/i.test(item.label);
  const namedScam = evidence.some((item) => item.checkId === "reputation" && item.state === "warn" && item.weight <= -12 && decisiveReputation(item));
  // The clone profile: aggregated, not a single fact. checkProfile only emits it
  // when several independent signals agree, so it is safe to treat as decisive.
  const cloneProfile = evidence.some((item) => item.id === "profile.clone" && item.state === "fail");

  const adverse = warningListed || adverseStatus || decisiveNegative || threatListed || scamWarning || namedScam || cloneProfile || (lookalike && score < 45);

  // Brand-level licensing: the same brand appears licensed in several jurisdictions even
  // though no register publishes this exact domain. Counting one family per jurisdiction
  // would inflate the score, so it is treated as a single, strong family.
  const licensedJurisdictions = new Set(
    evidence
      .filter((item) => item.checkId === "licence" && item.state === "ok" && /licence found via/i.test(item.label))
      .map((item) => item.label.split(": ").pop() ?? item.id)
  ).size;

  // Count independent families, not raw weights: one very strong source should not
  // substitute for six medium ones, but three agreeing ones should be enough.
  const families = [
    evidence.some((item) => item.checkId === "licence" && item.state === "ok" && item.weight >= 20),
    evidence.some((item) => item.checkId === "archive" && item.state === "ok"),
    evidence.some((item) => item.checkId === "threat" && item.state === "ok"),
    evidence.some((item) => item.checkId === "reputation" && item.weight > 0),
    evidence.some((item) => item.checkId === "rdap" && item.state === "ok"),
    evidence.some((item) => item.checkId === "popularity" && item.weight > 0),
    evidence.some((item) => item.checkId === "publisher" && item.state === "ok"),
    // A live, reachable casino page at this domain is its own family: the operator
    // demonstrably serves a product here, which a parked or dead domain does not.
    evidence.some((item) => item.id === "publisher.live"),
    evidence.some((item) => item.checkId === "catalog" && item.state === "ok"),
    evidence.some((item) => item.checkId === "claim" && item.state === "ok"),
    // A game URL that names a studio with a public corporate presence is its own
    // family: the software on the page can be traced to a licenced vendor.
    evidence.some((item) => item.id === "game.studio" && item.state === "ok")
  ];
  const signals = families.filter(Boolean).length;
  // A brand licensed in several jurisdictions is strongly corroborated even when the
  // exact TLD is not in a register (leovegas.se resolves through the group's licences).
  const multiJurisdictionBrand = licensedJurisdictions >= 2;

  if (adverse) return { verdict: "fake", score, signals, adverse };
  if (unvouchedGame) return { verdict: "fake", score, signals, adverse };

  // Licensed and consistent with its own claims: real.
  if (active && exactDomain && score >= 50) return { verdict: "real", score, signals, adverse };
  if (active && score >= 55) return { verdict: "real", score, signals, adverse };
  if (multiJurisdictionBrand && score >= 65) return { verdict: "real", score, signals, adverse };
  if (assessmentOnFile && exactDomain && score >= 40) return { verdict: "real", score, signals, adverse };

  // Broad, independently corroborated existence: a long-lived domain that is clean,
  // reviewed and popular is a real business even when no register publishes it.
  if (signals >= 3 && score >= 45) return { verdict: "real", score, signals, adverse };

  // A licence with caveats, or several positive families that do not fully agree.
  if ((active || assessmentOnFile || expired || multiJurisdictionBrand) && score >= 20) return { verdict: "caution", score, signals, adverse };
  if (signals >= 2 && score >= 28) return { verdict: "caution", score, signals, adverse };
  if (score >= 30) return { verdict: "caution", score, signals, adverse };

  // The page answered and something about it is real (rendered content, a licence claim,
  // a brand in the title). A live operator with no register record is "caution", never
  // "not enough data" — the data was thin, not absent.
  if (evidence.some((item) => item.id === "publisher.live") && score >= 8) {
    return { verdict: "caution", score, signals, adverse };
  }

  return { verdict: "unverified", score, signals, adverse };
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

  // One relay call fetches everything the browser cannot: DNS through a real
  // resolver, RDAP, the page HTML, review platforms and abuse feeds. It runs
  // before the page read so the page check can reuse the bytes.
  // An injected relay fetcher always means "a relay is available" — that is how
  // tests and a self-hosted relay opt in without depending on build-time config.
  const relay: RelayData | undefined = options.useRelay === false
    ? undefined
    : await fetchRelay(parsed.toString(), {
        signal: options.signal,
        fetcher: options.relayFetcher,
        // An injected fetcher ignores the URL, but `fetchRelay` still needs a
        // non-empty endpoint to know a relay is configured, so it gets a
        // placeholder when the build has no real relay.
        relayUrl: options.relayUrl ?? (options.relayFetcher ? DEFAULT_RELAY_URL || "https://relay.injected/probe" : undefined)
      }).then((payload) => payload as RelayData | undefined).catch(() => undefined);
  if (relay) context.relay = relay;
  if (relay?.page?.ok && relay.page.body && relay.page.body.length > 200) {
    // The relay page read is authoritative when it succeeded: it saw the same
    // HTML the browser would have downloaded, without CORS or bot-wall variance.
    context.relayPage = { html: relay.page.body, url: relay.page.url };
  }

  const completed: CheckResult[] = [];
  const run = async (result: Promise<CheckResult> | CheckResult) => {
    const resolved = await result;
    completed.push(resolved);
    options.onCheck?.(resolved);
    return resolved;
  };

  const pagePromise = options.readPage === false
    ? Promise.resolve<PageRead | undefined>(undefined)
    : readPage(parsed.toString(), {
        fetcher: context.fetcher,
        signal: options.signal,
        html: context.relayPage?.html,
        htmlUrl: context.relayPage?.url
      });

  // Every network source is fetched in parallel and independently: one slow or
  // blocked third party must never delay or poison the rest of the report.
  const archivePromise = getJson<WaybackResponse>(
    context,
    `https://archive.org/wayback/available?url=${encodeURIComponent(root)}`,
    8_000
  ).catch(() => undefined);
  const threatPromise = collectThreats(context.fetcher, root, options.signal, relay?.threats).catch((): ThreatSummary => ({ checked: 0, listed: [], error: "threat feeds unreachable" }));
  /**
   * Three review paths, best available first:
   *  1. the CI snapshot — authoritative, but only for brands it has seen;
   *  2. the relay, when one is configured;
   *  3. the public text reader, which needs no backend and is the only path that
   *     covers a brand-new clone (the snapshot has never heard of it).
   */
  const snapshotBrand = options.reviews?.brands?.[root];
  const reputationPromise = snapshotBrand
    ? collectReputation(context.fetcher, root, options.signal, options.reviews)
    : relay?.reviews
      ? Promise.resolve(summariseReputation(reputationFromRelay(root, relay.reviews), root))
      : collectReputationViaReader(context.fetcher, root, options.signal)
          .then((sources) => summariseReputation(sources, root))
          .catch(() => collectReputation(context.fetcher, root, options.signal, options.reviews));

  // Registry-backed checks do not need the page, so they run while it is still loading.
  // That removes a full network round-trip from the critical path.
  options.onCheckStart?.(EARLY_CHECKS);
  const earlySync: CheckResult[] = [
    checkStructure(context),
    checkLicence(context),
    checkWarnings(context),
    checkCoverage(context),
    checkInfrastructure(context)
  ];
  for (const result of earlySync) await run(result);

  const page = await pagePromise;
  if (page) {
    context.page = page.data;
    context.pageEntity = page.legalEntity;
    context.pageMethod = page.data.method;
    context.pageTitle = page.title;
  }

  const catalogEntry = findCatalogEntry(options.catalog, root, page?.operatorName ? [page.operatorName] : []);
  // The URL itself is parsed, not just the page: a slot route is the only reliable
  // way to know a game (and possibly a re-skin) is what the user asked about.
  const slot = parseSlotUrl(parsed.toString());
  const pageSync: CheckResult[] = [
    checkCatalog(context, catalogEntry),
    checkClaimedLicenceNumber(url, context, page?.licenceNumber),
    checkClaimedEntity(context, page?.legalEntity),
    checkPublisherClaims(context),
    checkGame(context, {
      url: parsed.toString(),
      isGameUrl: slot.isGame,
      slug: slot.provider,
      game: slot.game,
      title: page?.gameTitle,
      provider: page?.providerName,
      brands: [page?.operatorName, page?.title].filter((value): value is string => Boolean(value)),
      mentionsRegulator: page ? (page.data.licenceMentions?.length ?? 0) > 0 : undefined
    }),
  ];
  for (const result of pageSync) await run(result);
  options.onCheckStart?.([...PAGE_CHECKS, ...NETWORK_CHECKS]);
  const networkChecks: Array<Promise<CheckResult>> = [
    checkDns(context),
    checkRdap(context),
    checkTransport(context),
    checkPopularity(context),
    reputationPromise.then((summary) => {
      context.reputation = summary;
      return checkReputation(context);
    }),
    archivePromise.then((data) => {
      const archive = data ? analyseArchive(data) : undefined;
      context.archive = archive;
      return checkArchive(context, archive);
    }),
    threatPromise.then((summary) => {
      context.threat = summary;
      return checkThreats(summary);
    })
  ];
  for (const result of await Promise.allSettled(networkChecks)) {
    if (result.status === "fulfilled") await run(result.value);
    else await run({
      id: "network",
      label: "Network check",
      status: "error" as CheckState,
      evidence: [],
      summary: `A network source could not be reached (${result.reason instanceof Error ? result.reason.message : "unknown error"}). Unavailable sources are excluded from scoring.`
    });
  }

  // Runs last on purpose: it reads every other finding. A single young domain is
  // not fraud, and a single numbered brand is not fraud — the combination of a
  // brand-plus-number domain, a young registration, a slot URL, no licence
  // disclosure and no register record is the clone profile, and it belongs in
  // `fake`. It also needs the network checks (NXDOMAIN, hosting) to be present.
  await run(checkProfile(context, completed, { isGameUrl: slot.isGame, gameProvider: slot.provider }));

  completed.sort((a, b) => {
    const order = ["licence", "warnings", "claim", "entity", "structure", "profile", "dns", "rdap", "popularity", "reputation", "archive", "threat", "publisher", "game", "infra", "coverage", "transport"];
    return order.indexOf(a.id) - order.indexOf(b.id);
  });
  const evidence = completed.flatMap((result) => result.evidence);
  const licenceMatches = findLicencesForDomain(index, root);
  const regulators = registry.regulators.filter((regulator) => regulator.status === "synced");
  const recordsChecked = regulators.reduce((sum, regulator) => sum + regulator.licenceCount, 0);
  const base = {
    url: parsed.toString(), hostname, root, checks: completed, evidence, licenceMatches, slot,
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
  return { ...base, verdict, headline: HEADLINES[verdict], summary: SUMMARIES[verdict], score, confidence, explanation: explainScore(evidence, completed) };
}

export { regulatorTier };
/** Exposed for regression tests that replay evidence captured by a live scan. */
export const decideVerdict = decide;
