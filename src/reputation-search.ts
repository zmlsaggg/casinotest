import type { Evidence } from "./verification";

const REVIEW_SOURCES = [
  "trustpilot.com", "askgamblers.com", "casino.guru", "lcb.org",
  "casinomeister.com", "casino.org", "reddit.com"
];

export function rootDomain(hostname: string): string {
  const labels = hostname.toLowerCase().replace(/^www\./, "").split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const twoLevelSuffixes = new Set(["co.uk", "org.uk", "com.au", "net.au", "co.nz", "com.br", "co.za", "com.mx", "com.sg", "com.hk", "co.jp"]);
  const suffix = labels.slice(-2).join(".");
  return twoLevelSuffixes.has(suffix) ? labels.slice(-3).join(".") : labels.slice(-2).join(".");
}

/**
 * Searches the public first-page index via Jina Reader. Search presence is a
 * supporting reputation signal only: it never proves licensing or safety.
 */
export async function searchCasinoReputation(hostname: string, signal?: AbortSignal): Promise<Evidence[]> {
  const domain = rootDomain(hostname);
  if (!domain || !domain.includes(".")) return [];
  const query = encodeURIComponent(`"${domain}" casino reviews`);
  const searchUrl = `https://www.google.com/search?q=${query}`;
  try {
    const response = await fetch(`https://r.jina.ai/http://www.google.com/search?q=${query}`, {
      headers: { Accept: "text/plain" },
      signal: signal ?? AbortSignal.timeout(14000)
    });
    if (!response.ok) throw new Error(`Search reader returned HTTP ${response.status}`);
    const text = (await response.text()).slice(0, 180_000);
    const lower = text.toLowerCase();
    const found = REVIEW_SOURCES.filter((source) => lower.includes(source));
    if (!found.length) return [{
      level: "warning", label: "No indexed review-platform footprint found",
      detail: `The first-page search for the root domain ${domain} did not expose a recognised independent review platform. Search coverage varies; this is not evidence of fraud.`,
      sourceUrl: searchUrl
    }];
    return [{
      level: "info", label: "Independent review footprint",
      detail: `Search results for the root domain ${domain} mention ${found.length} recognised review/community source(s): ${found.join(", ")}. This is a reputation-discovery signal, not proof that reviews are genuine or that the casino is licensed.`,
      sourceUrl: searchUrl
    }];
  } catch (error) {
    return [{
      level: "warning", label: "Reputation search unavailable",
      detail: error instanceof Error ? error.message : "The public search reader could not be reached. Other checks remain available.",
      sourceUrl: searchUrl
    }];
  }
}
