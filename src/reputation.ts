/**
 * Independent reputation analysis.
 *
 * Three sources, each optional and independently fail-soft:
 *
 * 1. Casino Guru — publishes a public JSON-LD aggregate rating plus textual
 *    complaints/feedback on its operator pages. This is the strongest review
 *    signal because the site documents complaint resolution.
 * 2. Bing News RSS — a plain XML endpoint (no API key, no proxy) that reveals
 *    whether the brand has real press coverage, scam warnings or enforcement news.
 * 3. ScamAdviser — when reachable, contributes a trust percentage.
 *
 * Each source is queried concurrently against a hard per-source timeout so a slow
 * third party can never stall a scan. Nothing here is treated as proof: review
 * sentiment is supporting context and is scored far below a regulator record.
 */

export interface ReviewSource {
  id: "casino-guru" | "scamadviser" | "news";
  name: string;
  url?: string;
  ok: boolean;
  error?: string;
  /** 0-100, higher is better. */
  rating?: number;
  reviewCount?: number;
  complaints?: number;
  sentiment?: "positive" | "mixed" | "negative";
  headlines?: string[];
  listingUrl?: string;
}

export interface ReputationSummary {
  sources: ReviewSource[];
  reviewsFound: number;
  positive: number;
  negative: number;
  negativeThemes: string[];
  positiveThemes: string[];
  /** -1 to +1, derived from the sources that actually answered. */
  sentiment: number;
  scamWarning: boolean;
  /** True when every source failed to answer (as opposed to answering "no coverage"). */
  allFailed: boolean;
}

const TIMEOUT_MS = 9_000;

const NEGATIVE_THEMES: Array<[RegExp, string]> = [
  [/\b(not paid|no payout|payout (?:problem|issue|delay)|withdrawal (?:problem|issue|delay|refus)|refus(?:ed|ing) to pay|cannot withdraw|can't withdraw|stuck withdrawal)\b/i, "withdrawal / payout complaints"],
  [/\b(complaint|dispute|confiscat|seiz(?:ed|ing) (?:funds|winnings)|void(?:ed)? (?:bet|winnings))\b/i, "complaints and confiscated winnings"],
  [/\b(scam|fraud|fake|cheat(?:ed|ing)?|rigged|stole|stolen)\b/i, "fraud allegations"],
  [/\b(blocked account|account (?:closed|locked|blocked)|banned without)\b/i, "account closures"],
  [/\b(fine|penalt|sanction|enforcement|licence suspended|license suspended|revoked|blacklist)\b/i, "regulatory action"],
  [/\b(support (?:is )?(?:bad|poor|unhelpful)|no (?:response|reply) from support)\b/i, "support complaints"]
];

const POSITIVE_THEMES: Array<[RegExp, string]> = [
  [/\b(fast|quick|instant|prompt) (?:payout|withdrawal|payment)/i, "fast withdrawals"],
  [/\b(recommended|trusted|legit|reliable|safe)\b/i, "positive reputation"],
  [/\b(good|great|excellent) (?:support|service|customer service)\b/i, "good support"],
  [/\b(fair|transparent) (?:terms|conditions|bonus)/i, "fair terms"]
];

export const SCAM_WORDS = /\b(scam|fraud|illegal|blacklist(?:ed)?|unlicensed|fake|warning issued|beware)\b/i;

/** Strips markup so the sentiment matchers work on readable text. */
function toText(html: string): string {
  return html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#0?39;|&apos;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");
}

const decodeXml = (value: string) =>
  value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, " ");

async function getText(fetcher: typeof fetch, url: string, accept: string, signal?: AbortSignal): Promise<{ ok: boolean; status: number; body: string; finalUrl: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await fetcher(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: { Accept: accept, "User-Agent": "Mozilla/5.0 (compatible; SlotVerifier/3.0)" }
    });
    const body = await response.text();
    return { ok: response.ok, status: response.status, body, finalUrl: response.url || url };
  } catch (error) {
    return { ok: false, status: 0, body: "", finalUrl: url };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/* ------------------------------------------------------------------ */
/* Casino Guru                                                        */
/* ------------------------------------------------------------------ */

export async function fetchCasinoGuru(fetcher: typeof fetch, brand: string, signal?: AbortSignal): Promise<ReviewSource> {
  const slug = brand.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const base: ReviewSource = { id: "casino-guru", name: "Casino Guru", ok: false };
  if (slug.length < 3) return { ...base, error: "brand too short" };
  for (const path of [`/en/online-casinos/${slug}/`, `/en/casino-reviews/${slug}/`, `/online-casinos/${slug}/`]) {
    const url = `https://casino.guru${path}`;
    const result = await getText(fetcher, url, "text/html", signal);
    if (!result.ok || result.body.length < 1500) {
      if (result.status === 404) continue;
      return { ...base, url, error: result.status ? `HTTP ${result.status}` : "request failed" };
    }
    const text = toText(result.body);
    if (/page not found|404|we couldn't find/i.test(text.slice(0, 600))) continue;
    // JSON-LD aggregateRating is the most reliable published number.
    let rating: number | undefined;
    let reviewCount: number | undefined;
    for (const block of result.body.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
      try {
        const parsed = JSON.parse(block[1]) as unknown;
        const nodes = Array.isArray(parsed) ? parsed : [parsed];
        for (const node of nodes as Array<Record<string, unknown>>) {
          const aggregate = (node.aggregateRating ?? (node["@graph"] ? undefined : undefined)) as Record<string, unknown> | undefined;
          const value = Number(aggregate?.ratingValue);
          const count = Number(aggregate?.reviewCount ?? aggregate?.ratingCount);
          if (Number.isFinite(value) && value > 0 && value <= 10) {
            rating = Math.round(value);
            if (Number.isFinite(count)) reviewCount = count;
          }
        }
      } catch { /* malformed JSON-LD is ignored */ }
    }
    const starMatch = text.match(/(\d(?:[.,]\d)?)\s*(?:\/\s*10|out of 10)/i);
    if (rating === undefined && starMatch) {
      const value = Number(starMatch[1].replace(",", "."));
      if (value > 0 && value <= 10) rating = Math.round(value);
    }
    const complaints = Number(text.match(/(\d{1,4})\s+(?:complaints?|resolved complaints?)/i)?.[1] ?? Number.NaN);
    const negative = NEGATIVE_THEMES.filter(([pattern]) => pattern.test(text)).map(([, theme]) => theme);
    const positive = POSITIVE_THEMES.filter(([pattern]) => pattern.test(text)).map(([, theme]) => theme);
    const blocked = /access denied|cloudflare|attention required|captcha/i.test(text.slice(0, 800));
    if (blocked) return { ...base, url, error: "blocked by Casino Guru" };
    const found = rating !== undefined || complaintSignal(text);
    if (!found) continue;
    const sentiment = negative.length && !positive.length ? "negative" : negative.length && positive.length ? "mixed" : "positive";
    return {
      id: "casino-guru",
      name: "Casino Guru",
      url: `https://casino.guru${path}`,
      listingUrl: `https://casino.guru${path}`,
      ok: true,
      rating,
      reviewCount,
      complaints: Number.isFinite(complaints) ? complaints : undefined,
      sentiment
    };
  }
  return base;
}

function complaintSignal(text: string): boolean {
  return /\bcomplaints?\b/i.test(text) && (NEGATIVE_THEMES.some(([pattern]) => pattern.test(text)) || /\b\d{1,4}\b/.test(text));
}

/* ------------------------------------------------------------------ */
/* Bing News RSS (no key, no proxy)                                    */
/* ------------------------------------------------------------------ */

export async function fetchNews(fetcher: typeof fetch, brand: string, root: string, signal?: AbortSignal): Promise<ReviewSource> {
  const url = `https://www.bing.com/news/search?q=${encodeURIComponent(`"${brand}" OR "${root}"`)}&format=rss`;
  const base: ReviewSource = { id: "news", name: "News coverage", ok: false, url: `https://www.bing.com/news/search?q=${encodeURIComponent(brand)}` };
  const result = await getText(fetcher, url, "application/rss+xml, application/xml, text/xml", signal);
  if (!result.ok) return { ...base, error: result.status ? `HTTP ${result.status}` : "request failed" };
  const items = [...result.body.matchAll(/<item\b[\s\S]*?<\/item>/gi)].map((match) => match[0]);
  const headlines = items.map((item) => decodeXml(item.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").trim()).filter(Boolean);
  return { ...base, ok: true, headlines: headlines.slice(0, 8), sentiment: undefined };
}

/* ------------------------------------------------------------------ */
/* ScamAdviser                                                        */
/* ------------------------------------------------------------------ */

export async function fetchScamAdviser(fetcher: typeof fetch, root: string, signal?: AbortSignal): Promise<ReviewSource> {
  const url = `https://www.scamadviser.com/check-website/${encodeURIComponent(root)}`;
  const base: ReviewSource = { id: "scamadviser", name: "ScamAdviser", ok: false, url };
  const result = await getText(fetcher, url, "text/html", signal);
  if (!result.ok) return { ...base, error: result.status ? `HTTP ${result.status}` : "request failed" };
  const text = toText(result.body);
  const score = Number(text.match(/trust\s*score[^0-9]{0,40}(\d{1,3})\s*(?:%|\/\s*100)/i)?.[1]
    ?? text.match(/(\d{1,3})\s*(?:%|\/\s*100)[^.]{0,40}trust\s*score/i)?.[1]
    ?? Number.NaN);
  if (!Number.isFinite(score) || score > 100) return { ...base, error: "score not published in HTML" };
  const negative = NEGATIVE_THEMES.filter(([pattern]) => pattern.test(text)).map(([, theme]) => theme);
  return {
    ...base,
    ok: true,
    rating: score,
    sentiment: score >= 75 ? "positive" : score >= 50 ? "mixed" : "negative",
    complaints: undefined,
    error: negative.length ? undefined : undefined
  };
}

/* ------------------------------------------------------------------ */
/* Aggregation                                                        */
/* ------------------------------------------------------------------ */

export async function collectReputation(fetcher: typeof fetch, root: string, signal?: AbortSignal): Promise<ReputationSummary> {
  const brand = root.split(".")[0];
  const [guru, news, scamadviser] = await Promise.all([
    fetchCasinoGuru(fetcher, brand, signal).catch((error): ReviewSource => ({ id: "casino-guru", name: "Casino Guru", ok: false, error: String(error).slice(0, 120) })),
    fetchNews(fetcher, brand, root, signal).catch((error): ReviewSource => ({ id: "news", name: "News coverage", ok: false, error: String(error).slice(0, 120) })),
    fetchScamAdviser(fetcher, root, signal).catch((error): ReviewSource => ({ id: "scamadviser", name: "ScamAdviser", ok: false, error: String(error).slice(0, 120) }))
  ]);
  const sources = [guru, news, scamadviser];
  return summariseReputation(sources, root);
}

/** Pure aggregation so the sentiment model is unit-testable without the network. */
export function summariseReputation(sources: ReviewSource[], root: string): ReputationSummary {
  const answered = sources.filter((source) => source.ok);
  const ratings = answered.map((source) => source.rating).filter((value): value is number => Number.isFinite(value));
  const reviewCounts = answered.map((source) => source.reviewCount).filter((value): value is number => Number.isFinite(value));
  const positiveThemes: string[] = [];
  const negativeThemes: string[] = [];
  let scamWarning = false;

  for (const source of answered) {
    if (source.rating !== undefined) {
      if (source.rating >= 70) positiveThemes.push(`${source.name} rating ${source.rating}/100`);
      else if (source.rating < 45) negativeThemes.push(`${source.name} rating ${source.rating}/100`);
    }
    for (const headline of source.headlines ?? []) {
      for (const [pattern, theme] of NEGATIVE_THEMES) if (pattern.test(headline)) negativeThemes.push(`${theme} (${source.name})`);
      for (const [pattern] of POSITIVE_THEMES) if (pattern.test(headline)) positiveThemes.push(`${source.name} press`);
      if (SCAM_WORDS.test(headline) && new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(headline)) scamWarning = true;
    }
  }

  const uniqueNegative = [...new Set(negativeThemes)].slice(0, 6);
  const uniquePositive = [...new Set(positiveThemes)].slice(0, 6);
  const allFailed = answered.length === 0;

  // Sentiment blends published ratings with the theme balance.
  let sentiment = 0;
  if (ratings.length) {
    const mean = ratings.reduce((sum, value) => sum + value, 0) / ratings.length;
    sentiment += (mean - 50) / 50;
  }
  sentiment += Math.min(0.5, uniquePositive.length * 0.15);
  sentiment -= Math.min(0.8, uniqueNegative.length * 0.2);
  if (scamWarning) sentiment -= 0.6;

  return {
    sources,
    reviewsFound: reviewCounts.reduce((sum, value) => sum + value, 0),
    positive: uniquePositive.length,
    negative: uniqueNegative.length,
    negativeThemes: uniqueNegative,
    positiveThemes: uniquePositive,
    sentiment: Math.max(-1, Math.min(1, sentiment)),
    scamWarning,
    allFailed
  };
}
