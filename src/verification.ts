import type { UrlInspection } from "./domain";

export interface OperatorRecord {
  name: string;
  domains: string[];
  licenseNumber: string;
  regulator: string;
  status: "active" | "suspended" | "revoked" | "unknown";
  sourceUrl: string;
  checkedAt?: string;
}
export interface GameRecord {
  title: string;
  provider: string;
  sourceUrl: string;
}
export interface VerificationDataset {
  operators: OperatorRecord[];
  games: GameRecord[];
  updatedAt?: string;
}
export interface Evidence {
  level: "info" | "warning" | "danger";
  label: string;
  detail: string;
  sourceUrl?: string;
}
export interface VerificationResult {
  verdict: "verified" | "suspicious" | "unverified";
  title: string;
  summary: string;
  evidence: Evidence[];
  domain: string;
  datasetUpdatedAt?: string;
}

export const EMPTY_DATASET: VerificationDataset = { operators: [], games: [] };
const clean = (value: string) => value.trim().toLocaleLowerCase().replace(/^www\./, "");
const same = (a: string, b: string) => clean(a) === clean(b);

export function validateDataset(value: unknown): VerificationDataset {
  if (!value || typeof value !== "object") throw new Error("Dataset must be a JSON object.");
  const data = value as Record<string, unknown>;
  if (!Array.isArray(data.operators) || !Array.isArray(data.games)) {
    throw new Error("Dataset must contain operators[] and games[] arrays.");
  }
  const operators = data.operators.map((entry, index) => {
    if (!entry || typeof entry !== "object") throw new Error(`operators[${index}] must be an object.`);
    const row = entry as Record<string, unknown>;
    if (typeof row.name !== "string" || !Array.isArray(row.domains) || !row.domains.every((d) => typeof d === "string")
      || typeof row.licenseNumber !== "string" || typeof row.regulator !== "string"
      || !["active", "suspended", "revoked", "unknown"].includes(String(row.status))
      || typeof row.sourceUrl !== "string") throw new Error(`operators[${index}] has invalid fields.`);
    return row as unknown as OperatorRecord;
  });
  const games = data.games.map((entry, index) => {
    if (!entry || typeof entry !== "object") throw new Error(`games[${index}] must be an object.`);
    const row = entry as Record<string, unknown>;
    if (typeof row.title !== "string" || typeof row.provider !== "string" || typeof row.sourceUrl !== "string") {
      throw new Error(`games[${index}] has invalid fields.`);
    }
    return row as unknown as GameRecord;
  });
  return { operators, games, updatedAt: typeof data.updatedAt === "string" ? data.updatedAt : undefined };
}

export function verifySubmission(input: {
  inspection: UrlInspection;
  operatorName: string;
  gameTitle: string;
  providerName: string;
  dataset: VerificationDataset;
}): VerificationResult {
  const { inspection, dataset } = input;
  const evidence: Evidence[] = inspection.signals.map((signal) => ({ ...signal }));
  const domain = inspection.hostname ?? "";
  if (!domain || !inspection.normalizedUrl) {
    return { verdict: "suspicious", title: "Invalid address", summary: inspection.summary, evidence, domain };
  }
  const operator = dataset.operators.find((row) => same(row.name, input.operatorName));
  const game = dataset.games.find((row) => same(row.title, input.gameTitle));
  let operatorConfirmed = false;
  let gameConfirmed = false;

  if (input.operatorName.trim()) {
    if (!operator) {
      evidence.push({ level: "warning", label: "Operator not in loaded register", detail: "No matching operator exists in the imported regulator dataset. This is not proof that the operator is unlicensed." });
    } else if (operator.status !== "active") {
      evidence.push({ level: operator.status === "suspended" || operator.status === "revoked" ? "danger" : "warning", label: `Licence status: ${operator.status}`, detail: `The imported record lists ${operator.regulator} licence ${operator.licenseNumber} as ${operator.status}.`, sourceUrl: operator.sourceUrl });
    } else if (!operator.domains.some((registered) => same(registered, domain))) {
      evidence.push({ level: "danger", label: "Domain does not match operator record", detail: `The supplied domain is not listed for ${operator.name} in the imported register.`, sourceUrl: operator.sourceUrl });
    } else {
      operatorConfirmed = true;
      evidence.push({ level: "info", label: "Operator and domain match", detail: `${operator.name} / ${operator.licenseNumber} is listed as active by ${operator.regulator} for this exact domain.`, sourceUrl: operator.sourceUrl });
    }
  } else {
    evidence.push({ level: "warning", label: "Operator not supplied", detail: "Enter the casino/operator name to compare it with a regulator dataset." });
  }

  if (input.gameTitle.trim() || input.providerName.trim()) {
    if (!game) {
      evidence.push({ level: "warning", label: "Game not in loaded catalogue", detail: "No exact game title was found in the imported provider catalogue. Catalogue coverage may be incomplete." });
    } else if (!input.providerName.trim()) {
      evidence.push({ level: "warning", label: "Provider claim not supplied", detail: `The catalogue lists ${game.title} under ${game.provider}, but no claimed provider was entered for comparison.`, sourceUrl: game.sourceUrl });
    } else if (!same(game.provider, input.providerName)) {
      evidence.push({ level: "danger", label: "Provider mismatch", detail: `The imported catalogue associates ${game.title} with ${game.provider}, not ${input.providerName}.`, sourceUrl: game.sourceUrl });
    } else {
      gameConfirmed = true;
      evidence.push({ level: "info", label: "Game catalogue match", detail: `${game.title} is listed under ${game.provider} in the imported catalogue.`, sourceUrl: game.sourceUrl });
    }
  } else {
    evidence.push({ level: "warning", label: "Game details not supplied", detail: "Enter a game title and provider to check the imported catalogue." });
  }

  const hasDanger = evidence.some((item) => item.level === "danger");
  const verdict = hasDanger ? "suspicious" : operatorConfirmed && gameConfirmed ? "verified" : "unverified";
  return {
    verdict,
    title: verdict === "verified" ? "Evidence matches" : verdict === "suspicious" ? "Conflicting evidence found" : "Not enough evidence",
    summary: verdict === "verified"
      ? "Both operator/domain and game/provider matched the imported datasets. Confirm the linked primary sources and dataset freshness."
      : verdict === "suspicious"
        ? "At least one supplied detail conflicts with the imported evidence. Review the cited primary source before drawing a conclusion."
        : "Some checks could not be completed. Missing catalogue or register entries are not proof of fraud.",
    evidence,
    domain,
    datasetUpdatedAt: dataset.updatedAt
  };
}

export async function lookupDomainRdap(hostname: string, signal?: AbortSignal): Promise<Evidence[]> {
  const host = hostname.trim().toLowerCase();
  if (!host || host === "localhost" || !host.includes(".") || /^[0-9.]+$/.test(host)) {
    return [{ level: "warning", label: "RDAP skipped", detail: "RDAP lookup requires a public DNS hostname." }];
  }
  try {
    const response = await fetch(`https://rdap.org/domain/${encodeURIComponent(host)}`, {
      headers: { Accept: "application/rdap+json, application/json" },
      signal
    });
    if (!response.ok) throw new Error(`RDAP returned HTTP ${response.status}`);
    const data = await response.json() as { ldhName?: string; events?: Array<{ eventAction?: string; eventDate?: string }>; nameservers?: Array<{ ldhName?: string }> };
    const registration = data.events?.find((event) => event.eventAction === "registration");
    const expiration = data.events?.find((event) => event.eventAction === "expiration");
    return [
      { level: "info", label: "Domain registration record found", detail: `RDAP identifies ${data.ldhName ?? host}.`, sourceUrl: `https://rdap.org/domain/${encodeURIComponent(host)}` },
      ...(registration?.eventDate ? [{ level: "info" as const, label: "Registration date", detail: new Date(registration.eventDate).toLocaleDateString() }] : []),
      ...(expiration?.eventDate ? [{ level: "info" as const, label: "Registry expiry date", detail: new Date(expiration.eventDate).toLocaleDateString() }] : []),
      ...(data.nameservers?.length ? [{ level: "info" as const, label: "Nameservers", detail: data.nameservers.map((item) => item.ldhName).filter(Boolean).join(", ") }] : [])
    ];
  } catch (error) {
    return [{ level: "warning", label: "RDAP unavailable", detail: error instanceof Error ? error.message : "The browser could not access the RDAP service (network/CORS)." }];
  }
}
