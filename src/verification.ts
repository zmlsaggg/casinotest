import type { UrlInspection } from "./domain";

export interface OperatorRecord {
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
export interface GameRecord {
  title: string;
  provider: string;
  sourceUrl: string;
  softwareVersion?: string;
  certificateReference?: string;
  digitalSignature?: string;
  rtp?: number;
  testHouse?: string;
}
export interface DeniedUrlRecord {
  domain: string;
  regulator: string;
  reason: string;
  sourceUrl: string;
}
export interface VerificationDataset {
  operators: OperatorRecord[];
  games: GameRecord[];
  deniedUrls?: DeniedUrlRecord[];
  updatedAt?: string;
}
export interface Evidence {
  level: "info" | "warning" | "danger";
  label: string;
  detail: string;
  sourceUrl?: string;
}
export interface VerificationResult {
  verdict: "real" | "fake" | "no-enough-info";
  title: string;
  summary: string;
  evidence: Evidence[];
  domain: string;
  datasetUpdatedAt?: string;
  trustScore: number;
}
export interface VerificationClaims {
  inspection: UrlInspection;
  operatorName: string;
  legalEntity: string;
  licenseNumber: string;
  gameTitle: string;
  providerName: string;
  softwareVersion: string;
  digitalSignature: string;
  dataset: VerificationDataset;
}

export const EMPTY_DATASET: VerificationDataset = { operators: [], games: [], deniedUrls: [] };
const clean = (value: string) => value.trim().toLocaleLowerCase().replace(/^www\./, "");
const same = (a: string, b: string) => clean(a) === clean(b);
const domainMatches = (host: string, registered: string) => clean(host) === clean(registered);
function registrableDomain(hostname: string): string {
  const labels = clean(hostname).split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const suffix = labels.slice(-2).join(".");
  const twoLevelSuffixes = new Set(["co.uk", "org.uk", "com.au", "net.au", "co.nz", "com.br", "co.za", "com.mx", "com.sg", "com.hk", "co.jp"]);
  return twoLevelSuffixes.has(suffix) ? labels.slice(-3).join(".") : labels.slice(-2).join(".");
}
const safeSource = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  try { return new URL(value).protocol === "https:"; } catch { return false; }
};

export function validateDataset(value: unknown): VerificationDataset {
  if (!value || typeof value !== "object") throw new Error("Dataset must be a JSON object.");
  const data = value as Record<string, unknown>;
  if (!Array.isArray(data.operators) || !Array.isArray(data.games)) throw new Error("Dataset must contain operators[] and games[] arrays.");
  const operators = data.operators.map((entry, index) => {
    if (!entry || typeof entry !== "object") throw new Error(`operators[${index}] must be an object.`);
    const row = entry as Record<string, unknown>;
    if (typeof row.name !== "string" || !Array.isArray(row.domains) || !row.domains.every((d) => typeof d === "string")
      || typeof row.licenseNumber !== "string" || typeof row.regulator !== "string"
      || !["active", "suspended", "revoked", "unknown"].includes(String(row.status)) || !safeSource(row.sourceUrl)
      || (row.tradingNames !== undefined && (!Array.isArray(row.tradingNames) || !row.tradingNames.every((v) => typeof v === "string")))
      || (row.permittedActivities !== undefined && (!Array.isArray(row.permittedActivities) || !row.permittedActivities.every((v) => typeof v === "string")))) {
      throw new Error(`operators[${index}] has invalid fields or a non-HTTPS source URL.`);
    }
    return row as unknown as OperatorRecord;
  });
  const games = data.games.map((entry, index) => {
    if (!entry || typeof entry !== "object") throw new Error(`games[${index}] must be an object.`);
    const row = entry as Record<string, unknown>;
    if (typeof row.title !== "string" || typeof row.provider !== "string" || !safeSource(row.sourceUrl)
      || (row.rtp !== undefined && (typeof row.rtp !== "number" || row.rtp <= 0 || row.rtp > 100))) {
      throw new Error(`games[${index}] has invalid fields, RTP or a non-HTTPS source URL.`);
    }
    return row as unknown as GameRecord;
  });
  const deniedUrls = data.deniedUrls === undefined ? [] : data.deniedUrls;
  if (!Array.isArray(deniedUrls)) throw new Error("deniedUrls must be an array.");
  const denied = deniedUrls.map((entry, index) => {
    if (!entry || typeof entry !== "object") throw new Error(`deniedUrls[${index}] must be an object.`);
    const row = entry as Record<string, unknown>;
    if (typeof row.domain !== "string" || typeof row.regulator !== "string" || typeof row.reason !== "string" || !safeSource(row.sourceUrl)) {
      throw new Error(`deniedUrls[${index}] has invalid fields or a non-HTTPS source URL.`);
    }
    return row as unknown as DeniedUrlRecord;
  });
  return { operators, games, deniedUrls: denied, updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : undefined };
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
  const left = clean(a).replace(/[^a-z0-9]/g, "");
  const right = clean(b).replace(/[^a-z0-9]/g, "");
  if (!left || !right) return 0;
  return 1 - editDistance(left, right) / Math.max(left.length, right.length);
}
function looksLikeKnownDomain(host: string, dataset: VerificationDataset): string | undefined {
  for (const operator of dataset.operators) {
    for (const official of operator.domains) {
      if (host !== official && similarity(host, official) >= 0.82) return official;
    }
  }
  return undefined;
}


/** Transparent, capped evidence weights. Missing evidence is neutral, not proof of fraud. */
export function calculateTrustScore(evidence: Evidence[]): number {
  let score = 25;
  for (const item of evidence) {
    const label = item.label.toLowerCase();
    if (label === "operator found by exact domain") score += 48;
    else if (label === "licensee, licence and domain match") score += 22;
    else if (label === "game title and provider match") score += 18;
    else if (label === "testing certificate reference available") score += 10;
    else if (label === "domain registration record found") score += 4;
    else if (label === "https enabled") score += 2;
    else if (label === "independent review footprint") {
      const count = Number(item.detail.match(/mention (\d+)/i)?.[1] ?? 1);
      score += Math.min(5, count) * 4;
    } else if (label === "registration date") score += 2;
    else if (label === "publisher metadata extracted" || label === "page title") score += 1;
    else if (label === "domain appears on regulator warning list") score -= 100;
    else if (label.startsWith("licence status: suspended") || label.startsWith("licence status: revoked")) score -= 80;
    else if (label.startsWith("licence status: unknown")) score -= 20;
    else if (label === "legal entity mismatch" || label === "licence number mismatch" || label === "exact website domain mismatch" || label.includes("licence scope")) score -= 55;
    else if (label === "provider mismatch") score -= 25;
    else if (label.includes("digital signature mismatch")) score -= 40;
    else if (label.includes("software version mismatch")) score -= 30;
    else if (label === "possible lookalike domain") score -= 18;
    else if (label === "recently registered domain") score -= 5;
    else if (label === "no https") score -= 3;
    else if (item.level === "danger") score -= 35;
  }
  return Math.max(0, Math.min(100, Math.round(score)));
}

export function verifySubmission(input: VerificationClaims): VerificationResult {
  const { inspection, dataset } = input;
  const evidence: Evidence[] = inspection.signals.map((signal) => ({ ...signal }));
  const domain = inspection.hostname ? registrableDomain(inspection.hostname) : "";
  if (!domain || !inspection.normalizedUrl) {
    return { verdict: "no-enough-info", title: "Invalid address", summary: inspection.summary, evidence, domain, trustScore: 0 };
  }

  const denied = (dataset.deniedUrls ?? []).find((record) => domainMatches(domain, record.domain));
  if (denied) evidence.push({
    level: "danger", label: "Domain appears on regulator warning list",
    detail: `${domain} is listed by ${denied.regulator}: ${denied.reason}`,
    sourceUrl: denied.sourceUrl
  });

  const lookalike = looksLikeKnownDomain(domain, dataset);
  if (lookalike && !denied) evidence.push({
    level: "warning", label: "Possible lookalike domain",
    detail: `This hostname resembles ${lookalike}, which appears in the imported operator register. Similarity is a warning signal, not proof of impersonation.`
  });

  const domainOperator = dataset.operators.find((row) =>
    row.domains.some((registered) => domainMatches(domain, registered))
  );
  const namedOperator = dataset.operators.find((row) =>
    same(row.name, input.operatorName) || (row.tradingNames ?? []).some((name) => same(name, input.operatorName))
  );
  // Prefer an exact registered-domain hit: it works even when the casino blocks scraping.
  const operator = domainOperator ?? namedOperator;
  let operatorConfirmed = false;
  if (operator) {
    const legalEntityMatches = !input.legalEntity.trim() || same(operator.name, input.legalEntity);
    const licenseMatches = !input.licenseNumber.trim() || same(operator.licenseNumber, input.licenseNumber);
    const hostMatches = operator.domains.some((registered) => domainMatches(domain, registered));
    const activityMatches = !operator.permittedActivities?.length || operator.permittedActivities.some((activity) => /remote.*casino|casino.*remote|online.*casino/i.test(activity));
    if (domainOperator) evidence.push({ level: "info", label: "Operator found by exact domain", detail: `${domain} is listed under ${operator.name} in the ${operator.regulator} register. No manual operator name was needed.`, sourceUrl: operator.sourceUrl });
    if (operator.status !== "active") {
      evidence.push({ level: operator.status === "suspended" || operator.status === "revoked" ? "danger" : "warning", label: `Licence status: ${operator.status}`, detail: operator.statusDetail ?? `${operator.regulator} lists licence ${operator.licenseNumber} as ${operator.status}.`, sourceUrl: operator.sourceUrl });
    }
    if (!legalEntityMatches) evidence.push({ level: "danger", label: "Legal entity mismatch", detail: `The register identifies the licensee as ${operator.name}, not ${input.legalEntity}.`, sourceUrl: operator.sourceUrl });
    if (!licenseMatches) evidence.push({ level: "danger", label: "Licence number mismatch", detail: `The official record lists ${operator.licenseNumber}, not the supplied number.`, sourceUrl: operator.sourceUrl });
    if (!hostMatches) evidence.push({ level: "danger", label: "Exact website domain mismatch", detail: `The domain ${domain} is not listed for ${operator.name}. A licence belonging to the same brand or company does not automatically cover another domain.`, sourceUrl: operator.sourceUrl });
    if (!activityMatches) evidence.push({ level: "danger", label: "Licence scope does not show remote casino activity", detail: "The imported record does not list a matching remote/online casino activity.", sourceUrl: operator.sourceUrl });
    if (operator.status === "active" && legalEntityMatches && licenseMatches && hostMatches && activityMatches) {
      operatorConfirmed = true;
      evidence.push({ level: "info", label: "Licensee, licence and domain match", detail: `${operator.name} / ${operator.licenseNumber} is listed as active by ${operator.regulator} for this domain.`, sourceUrl: operator.sourceUrl });
    }
  } else if (input.operatorName.trim()) {
    evidence.push({ level: "warning", label: "Operator not in loaded register", detail: "No matching operator or exact website domain exists in the loaded official register. This is not proof that the operator is unlicensed." });
  } else {
    evidence.push({ level: "warning", label: "No exact domain match in loaded register", detail: "The domain was checked automatically, but no exact match was found in the loaded regulator data. No manual company details are required for this result." });
  }

  const game = dataset.games.find((row) => same(row.title, input.gameTitle));
  let gameConfirmed = false;
  if (input.gameTitle.trim()) {
    if (!game) evidence.push({ level: "warning", label: "Game not in loaded catalogue", detail: "No exact game title was found in the imported provider catalogue. Catalogue coverage may be incomplete." });
    else {
      const providerMatches = !!input.providerName.trim() && same(game.provider, input.providerName);
      if (!input.providerName.trim()) evidence.push({ level: "warning", label: "Provider claim not supplied", detail: `The catalogue lists ${game.title} under ${game.provider}, but no provider claim was entered.`, sourceUrl: game.sourceUrl });
      else if (!providerMatches) evidence.push({ level: "danger", label: "Provider mismatch", detail: `The imported catalogue associates ${game.title} with ${game.provider}, not ${input.providerName}.`, sourceUrl: game.sourceUrl });
      else {
        gameConfirmed = true;
        evidence.push({ level: "info", label: "Game title and provider match", detail: `${game.title} is listed under ${game.provider}.`, sourceUrl: game.sourceUrl });
      }
      if (input.softwareVersion.trim()) {
        if (!game.softwareVersion) evidence.push({ level: "warning", label: "Software version not published in dataset", detail: "The imported catalogue has no software-version reference for this game.", sourceUrl: game.sourceUrl });
        else if (!same(game.softwareVersion, input.softwareVersion)) {
          gameConfirmed = false;
          evidence.push({ level: "danger", label: "Game software version mismatch", detail: `The official record lists ${game.softwareVersion}, not ${input.softwareVersion}.`, sourceUrl: game.sourceUrl });
        } else evidence.push({ level: "info", label: "Software version matches", detail: `Version ${game.softwareVersion} matches the imported record.`, sourceUrl: game.sourceUrl });
      }
      if (input.digitalSignature.trim()) {
        if (!game.digitalSignature) evidence.push({ level: "warning", label: "No digital signature in dataset", detail: "The imported source does not publish a signature to compare. The supplied value cannot be authenticated." });
        else if (!same(game.digitalSignature, input.digitalSignature)) {
          gameConfirmed = false;
          evidence.push({ level: "danger", label: "Game digital signature mismatch", detail: "The supplied signature differs from the imported game record.", sourceUrl: game.sourceUrl });
        } else evidence.push({ level: "info", label: "Game digital signature matches", detail: "The supplied signature matches the imported record.", sourceUrl: game.sourceUrl });
      }
      if (input.providerName.trim() && !providerMatches) gameConfirmed = false;
      if (game.certificateReference) evidence.push({ level: "info", label: "Testing certificate reference available", detail: `${game.testHouse ?? "Independent test house"} certificate: ${game.certificateReference}.`, sourceUrl: game.sourceUrl });
      if (game.rtp !== undefined) evidence.push({ level: "info", label: "Published theoretical RTP", detail: `${game.rtp.toFixed(2)}% theoretical RTP is recorded. RTP is not a prediction of an individual session.`, sourceUrl: game.sourceUrl });
    }
  }

  let datasetFresh = false;
  if (dataset.updatedAt) {
    const updated = Date.parse(dataset.updatedAt);
    const ageDays = Number.isFinite(updated) ? (Date.now() - updated) / 86_400_000 : Number.POSITIVE_INFINITY;
    datasetFresh = ageDays >= -1 && ageDays <= 180;
    if (!datasetFresh) evidence.push({ level: "warning", label: "Imported data may be stale", detail: "The dataset snapshot is older than 180 days or has an invalid date. Refresh it from the primary source before relying on a positive match." });
  } else evidence.push({ level: "warning", label: "Dataset date missing", detail: "The imported snapshot has no updatedAt date; its freshness cannot be established." });

  const hasDanger = evidence.some((item) => item.level === "danger");
  const trustScore = calculateTrustScore(evidence);
  const verdict = hasDanger ? "fake" : operatorConfirmed && datasetFresh && !lookalike && trustScore >= 75 ? "real" : "no-enough-info";
  return {
    verdict,
    title: verdict === "real" ? "Primary records match" : verdict === "fake" ? "Strong conflicting or adverse evidence" : "Not enough current evidence",
    summary: verdict === "real"
      ? "Current official records match the operator, exact domain and licence scope. If a game URL was supplied, its available catalogue evidence is shown separately. This is not a live audit of the casino or game binary."
      : verdict === "fake"
        ? "A strong mismatch or official regulator warning was found. Open the linked primary source and verify the record before taking action."
        : "Some checks are missing, inconclusive or stale. Missing records, young domains and HTTPS alone do not prove a site is fake.",
    evidence,
    domain,
    datasetUpdatedAt: dataset.updatedAt,
    trustScore
  };
}

export async function lookupDomainRdap(hostname: string, signal?: AbortSignal): Promise<Evidence[]> {
  const host = hostname.trim().toLowerCase();
  if (!host || host === "localhost" || !host.includes(".") || /^[0-9.]+$/.test(host)) {
    return [{ level: "warning", label: "RDAP skipped", detail: "RDAP lookup requires a public DNS hostname." }];
  }
  try {
    const response = await fetch(`https://rdap.org/domain/${encodeURIComponent(host)}`, { headers: { Accept: "application/rdap+json, application/json" }, signal });
    if (!response.ok) throw new Error(`RDAP returned HTTP ${response.status}`);
    const data = await response.json() as { ldhName?: string; events?: Array<{ eventAction?: string; eventDate?: string }>; nameservers?: Array<{ ldhName?: string }> };
    const registration = data.events?.find((event) => event.eventAction === "registration");
    const expiration = data.events?.find((event) => event.eventAction === "expiration");
    const evidence: Evidence[] = [{ level: "info", label: "Domain registration record found", detail: `RDAP identifies ${data.ldhName ?? host}.`, sourceUrl: `https://rdap.org/domain/${encodeURIComponent(host)}` }];
    if (registration?.eventDate) {
      const ageDays = (Date.now() - Date.parse(registration.eventDate)) / 86_400_000;
      evidence.push({ level: ageDays < 180 ? "warning" : "info", label: ageDays < 180 ? "Recently registered domain" : "Registration date", detail: `Registered ${new Date(registration.eventDate).toLocaleDateString()}. A young domain is a weak risk signal only; legitimate sites can also be new.` });
    }
    if (expiration?.eventDate) evidence.push({ level: "info", label: "Registry expiry date", detail: new Date(expiration.eventDate).toLocaleDateString() });
    if (data.nameservers?.length) evidence.push({ level: "info", label: "Nameservers", detail: data.nameservers.map((item) => item.ldhName).filter(Boolean).join(", ") });
    return evidence;
  } catch (error) {
    return [{ level: "warning", label: "RDAP unavailable", detail: error instanceof Error ? error.message : "The browser could not access the RDAP service (network/CORS)." }];
  }
}
