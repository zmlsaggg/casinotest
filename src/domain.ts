export type Verdict = "verified" | "suspicious" | "unverified";

export interface UrlInspection {
  input: string;
  normalizedUrl?: string;
  hostname?: string;
  verdict: Verdict;
  title: string;
  summary: string;
  signals: Array<{ level: "info" | "warning" | "danger"; label: string; detail: string }>;
}

/**
 * Only treat a URL as a game scan when its path/query explicitly identifies
 * a game route. Casino homepages, marketing pages and generic sections remain
 * operator/domain scans and must never require a provider.
 */
export function isSpecificGameUrl(rawUrl: string): boolean {
  try {
    const url = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`);
    const segments = decodeURIComponent(url.pathname).toLowerCase().split("/").filter(Boolean);
    const gameRoute = /^(games?|slots?|play|launch|demo|game-launch)$/i;
    if (segments.some((segment) => gameRoute.test(segment))) return true;
    const gameQueryKeys = new Set(["game", "gameid", "game_id", "slot", "slotid", "slot_id", "launch", "provider"]);
    return Array.from(url.searchParams.keys()).some((key) => gameQueryKeys.has(key.toLowerCase()));
  } catch {
    return false;
  }
}

/**
 * Performs local URL hygiene checks only. It does not establish licensing,
 * game authenticity, or casino legitimacy.
 */
export function inspectUrl(rawInput: string): UrlInspection {
  const input = rawInput.trim();
  const signals: UrlInspection["signals"] = [];

  if (!input) {
    return {
      input,
      verdict: "unverified",
      title: "No URL provided",
      summary: "Paste the casino page or game URL to begin.",
      signals
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
  } catch {
    return {
      input,
      verdict: "suspicious",
      title: "Invalid URL",
      summary: "The supplied value could not be parsed as a web address.",
      signals: [{ level: "danger", label: "Malformed address", detail: "Check the spelling and try again." }]
    };
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    signals.push({ level: "danger", label: "Unsupported protocol", detail: "Only HTTP and HTTPS web addresses are accepted." });
  }
  if (parsed.username || parsed.password) {
    signals.push({ level: "danger", label: "Embedded credentials", detail: "The URL contains a username or password component." });
  }
  if (parsed.protocol === "http:") {
    signals.push({ level: "warning", label: "No HTTPS", detail: "The address uses an unencrypted HTTP connection." });
  } else {
    signals.push({ level: "info", label: "HTTPS enabled", detail: "The URL uses HTTPS. This does not prove that the site is trustworthy." });
  }
  if (parsed.hostname.startsWith("xn--") || parsed.hostname.split(".").some((part) => part.startsWith("xn--"))) {
    signals.push({ level: "warning", label: "Internationalized domain", detail: "The hostname contains an IDN/Punycode label; inspect it carefully for lookalike characters." });
  }
  if (parsed.hostname.split(".").length < 2 || parsed.hostname === "localhost") {
    signals.push({ level: "warning", label: "Unusual hostname", detail: "This does not look like a typical public website hostname." });
  }

  const normalizedUrl = parsed.toString();
  return {
    input,
    normalizedUrl,
    hostname: parsed.hostname,
    verdict: "unverified",
    title: "Not verified yet",
    summary: "Basic URL checks are complete. Licensing, game-provider identity, and page authenticity have not been checked yet.",
    signals
  };
}
