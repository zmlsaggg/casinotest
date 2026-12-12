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
  id: "casino-guru" | "trustpilot" | "scamadviser" | "news";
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
  /** Negative themes parsed from the platform page itself. */
  themes?: string[];
  positiveThemes?: string[];
}

/** One row of the CI-collected review snapshot (public/data/reviews.json). */
export interface PublishedReview {
  source: string | null;
  rating: number | null;
  reviews?: number;
  negativeThemes?: string[];
  positiveThemes?: string[];
  checkedAt?: string;
  url?: string;
}

export interface ReviewDataset {
  generatedAt?: string;
  brands: Record<string, PublishedReview>;
}

/** Converts a published review row into the source shape the scorer understands. */
export function publishedToSource(domain: string, entry: PublishedReview): ReviewSource {
  return {
    id: entry.source === "Trustpilot" ? "trustpilot" : entry.source === "Casino Guru" ? "casino-guru" : "casino-guru",
    name: entry.source ?? "Review index",
    ok: Boolean(entry.rating) || Boolean(entry.negativeThemes?.length),
    url: entry.url,
    rating: entry.rating ?? undefined,
    reviewCount: entry.reviews ?? undefined,
    themes: entry.negativeThemes ?? [],
    positiveThemes: entry.positiveThemes ?? [],
    sentiment: entry.rating === null || entry.rating === undefined
      ? undefined
      : entry.rating >= 70 ? "positive" : entry.rating >= 45 ? "mixed" : "negative"
  };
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
/* Review platforms (multi-provider, keyless)                          */
/* ------------------------------------------------------------------ */

const REVIEW_PLATFORMS: Array<{ id: ReviewSource["id"]; name: string; build: (slug: string) => string[] }> = [
  {
    id: "casino-guru",
    name: "Casino Guru",
    build: (slug) => [`https://casino.guru/en/online-casinos/${slug}/`, `https://casino.guru/en/casino-reviews/${slug}/`]
  },
  {
    id: "trustpilot",
    name: "Trustpilot",
    build: (slug) => [
      `https://www.trustpilot.com/review/${slug}.com`,
      `https://www.trustpilot.com/review/${slug}.com?languages=all`,
      `https://uk.trustpilot.com/review/${slug}.com`
    ]
  }
];

/** Extracts a 0-100 rating plus review volume from a platform page, if published. */
function parsePlatformRating(html: string, text: string): { rating?: number; reviewCount?: number; complaints?: number; themes: string[]; positiveThemes: string[] } {
  let rating: number | undefined;
  let reviewCount: number | undefined;

  for (const block of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(block[1]) as unknown;
      const nodes = Array.isArray(parsed) ? parsed : [parsed];
      for (const node of nodes as Array<Record<string, unknown>>) {
        const aggregate = node.aggregateRating as Record<string, unknown> | undefined;
        const value = Number(aggregate?.ratingValue);
        const count = Number(aggregate?.reviewCount ?? aggregate?.ratingCount);
        if (Number.isFinite(value) && value > 0) {
          // Normalise both 1-5 star and 0-10 scales to 0-100.
          const scale = value <= 5 ? 20 : value <= 10 ? 10 : 1;
          rating = Math.round(Math.min(100, value * scale));
          if (Number.isFinite(count)) reviewCount = count;
        }
      }
    } catch { /* ignore malformed JSON-LD */ }
  }

  if (rating === undefined) {
    const outOfTen = text.match(/(\d(?:\.\d)?)\s*(?:\/|out of)\s*10/i);
    const outOfFive = text.match(/(\d(?:\.\d)?)\s*(?:\/|out of)\s*5\b/i);
    const trustscore = text.match(/trustscore\s*[:\s](\d(?:\.\d)?)/i);
    const percent = text.match(/(\d{2,3})\s*%/);
    if (outOfTen) rating = Math.round(Number(outOfTen[1]) * 10);
    else if (trustscore) rating = Math.round(Number(trustscore[1]) * 20);
    else if (outOfFive) rating = Math.round(Number(outOfFive[1]) * 20);
    else if (percent && Number(percent[1]) <= 100) rating = Number(percent[1]);
  }
  if (reviewCount === undefined) {
    const count = text.match(/([\d,.]+)\s+(?:total\s+)?reviews?/i)?.[1]?.replace(/[.,]/g, "");
    if (count && Number(count) > 0) reviewCount = Number(count);
  }
  const complaints = Number(text.match(/(\d{1,4})\s+(?:complaints?|resolved complaints?)/i)?.[1] ?? Number.NaN);
  return {
    rating: rating && rating > 0 ? Math.min(100, rating) : undefined,
    reviewCount,
    complaints: Number.isFinite(complaints) ? complaints : undefined,
    themes: NEGATIVE_THEMES.filter(([pattern]) => pattern.test(text)).map(([, theme]) => theme),
    positiveThemes: POSITIVE_THEMES.filter(([pattern]) => pattern.test(text)).map(([, theme]) => theme)
  };
}

async function fetchPlatform(fetcher: typeof fetch, platform: typeof REVIEW_PLATFORMS[number], slug: string, signal?: AbortSignal): Promise<ReviewSource> {
  const base: ReviewSource = { id: platform.id, name: platform.name, ok: false };
  let lastError = "no page found";
  for (const url of platform.build(slug)) {
    const result = await getText(fetcher, url, "text/html", signal);
    if (!result.ok) {
      lastError = result.status ? `HTTP ${result.status}` : "request failed";
      // A 403 on one path is worth trying the next variant; a 404 is not.
      if (result.status === 403 || result.status === 429) continue;
      if (result.status === 404) continue;
      continue;
    }
    const text = toText(result.body);
    if (/page not found|couldn't find|we can't find|404 not found/i.test(text.slice(0, 500))) continue;
    if (/access denied|attention required|captcha|just a moment/i.test(text.slice(0, 900))) {
      lastError = "blocked by bot protection";
      continue;
    }
    const parsed = parsePlatformRating(result.body, text);
    if (parsed.rating === undefined && parsed.reviewCount === undefined && !parsed.themes.length) {
      lastError = "no rating published";
      continue;
    }
    const sentiment = parsed.themes.length && !parsed.positiveThemes.length
      ? "negative"
      : parsed.themes.length
        ? "mixed"
        : "positive";
    return {
      id: platform.id,
      name: platform.name,
      ok: true,
      url,
      listingUrl: url,
      rating: parsed.rating,
      reviewCount: parsed.reviewCount,
      complaints: parsed.complaints,
      sentiment,
      themes: parsed.themes,
      positiveThemes: parsed.positiveThemes
    } as ReviewSource;
  }
  return { ...base, error: lastError };
}

/** Backwards-compatible single-platform helper used by tests and diagnostics. */
export async function fetchCasinoGuru(fetcher: typeof fetch, brand: string, signal?: AbortSignal): Promise<ReviewSource> {
  const slug = brand.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  if (slug.length < 3) return { id: "casino-guru", name: "Casino Guru", ok: false, error: "brand too short" };
  return fetchPlatform(fetcher, REVIEW_PLATFORMS[0], slug, signal);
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

/**
 * Review collection. The CI snapshot is authoritative for ratings because browser
 * fetches to review platforms are blocked by CORS. Live checks are still attempted
 * for brands the snapshot does not cover yet.
 */
/**
 * Parses review pages that a server-side relay already fetched. Each section is
 * the same HTML the direct path would have downloaded, so the parsing rules are
 * identical — only the transport differs.
 */
export function reputationFromRelay(
  root: string,
  payload: { guru?: { ok?: boolean; status?: number; body?: string; url?: string }; trustpilot?: { ok?: boolean; status?: number; body?: string; url?: string }; scamadviser?: { ok?: boolean; status?: number; body?: string; url?: string }; news?: { ok?: boolean; status?: number; body?: string; url?: string } }
): ReviewSource[] {
  const fromHtml = (id: ReviewSource["id"], name: string, section?: { ok?: boolean; status?: number; body?: string; url?: string }): ReviewSource => {
    if (!section?.ok || !section.body) return { id, name, ok: false, error: section?.status ? `HTTP ${section.status}` : "request failed" };
    const text = toText(section.body);
    if (/access denied|attention required|captcha|just a moment|are you a robot/i.test(text.slice(0, 1200))) {
      return { id, name, ok: false, error: "blocked by bot protection" };
    }
    if (/page not found|404 not found|couldn't find|we can't find/i.test(text.slice(0, 400))) {
      return { id, name, ok: false, error: "no listing for this brand" };
    }
    const parsed = parsePlatformRating(section.body, text);
    // A platform page with no rating but real complaints text is still usable:
    // "documented withdrawal complaints" is negative evidence on its own.
    if (parsed.rating === undefined && parsed.reviewCount === undefined && !parsed.themes.length) {
      return { id, name, ok: false, error: "no rating published" };
    }
    return {
      id, name, ok: true, url: section.url, listingUrl: section.url,
      rating: parsed.rating, reviewCount: parsed.reviewCount, complaints: parsed.complaints,
      sentiment: parsed.themes.length && !parsed.positiveThemes.length ? "negative" : parsed.themes.length ? "mixed" : "positive",
      themes: parsed.themes, positiveThemes: parsed.positiveThemes
    };
  };

  const news: ReviewSource = (() => {
    const section = payload.news;
    const base: ReviewSource = { id: "news", name: "News coverage", ok: false };
    if (!section?.ok || !section.body) return { ...base, error: section?.status ? `HTTP ${section.status}` : "request failed" };
    const items = [...section.body.matchAll(/<item\b[\s\S]*?<\/item>/gi)].map((match) => match[0]);
    const headlines = items.map((item) => decodeXml(item.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").trim()).filter(Boolean);
    return { ...base, ok: true, headlines: headlines.slice(0, 8) };
  })();

  return [
    fromHtml("casino-guru", "Casino Guru", payload.guru),
    fromHtml("trustpilot", "Trustpilot", payload.trustpilot),
    fromHtml("scamadviser", "ScamAdviser", payload.scamadviser),
    news
  ];
}

/**
 * Reviews with no backend at all.
 *
 * Review platforms send no CORS headers, so a browser cannot read them directly.
 * The public text reader does send them and returns rendered page text, which is
 * all the rating parser needs: Trustpilot's `3.9 / 5`, ScamAdviser's trust score
 * and Casino Guru's rating all survive as text.
 *
 * Order matters: the CI snapshot stays authoritative for brands it covers, and
 * this path fills the gap for every other domain — including clones, which are
 * exactly the ones the snapshot never saw.
 */
const READER = (url: string) => `https://r.jina.ai/${url}`;

async function readViaReader(fetcher: typeof fetch, url: string, signal?: AbortSignal): Promise<string | undefined> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    const onAbort = () => controller.abort();
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await fetcher(READER(url), {
        signal: controller.signal,
        headers: { Accept: "text/plain", "X-Return-Format": "markdown" }
      });
      if (!response.ok) return undefined;
      return (await response.text()).slice(0, 400_000);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  } catch {
    return undefined;
  }
}

/**
 * Parses a review page that arrived as plain text (reader output) instead of HTML.
 * Trustpilot publishes the score in its own title, which is the most reliable
 * place on the page.
 */
export function reviewFromText(id: ReviewSource["id"], name: string, url: string, text: string): ReviewSource {
  const base: ReviewSource = { id, name, ok: false, url };
  const title = text.match(/^Title:\s*(.+)$/m)?.[1] ?? "";
  const haystack = `${title}\n${text}`;

  let rating: number | undefined;
  const titleScore = title.match(/(\d(?:\.\d)?)\s*\/\s*5/);
  const tenScore = haystack.match(/(\d(?:\.\d)?)\s*(?:\/|out of)\s*10\b/);
  const trustScore = haystack.match(/trust\s*score[^0-9]{0,40}(\d{1,3})\s*(?:%|\/\s*100)/i)
    ?? haystack.match(/(\d{1,3})\s*(?:%|\/\s*100)[^.\n]{0,40}trust\s*score/i);
  if (titleScore) rating = Math.round(Number(titleScore[1]) * 20);
  else if (tenScore) rating = Math.round(Number(tenScore[1]) * 10);
  else if (trustScore && Number(trustScore[1]) <= 100) rating = Number(trustScore[1]);

  const reviewCount = (() => {
    const raw = haystack.match(/([\d.,]+)\s*(?:total\s+)?reviews?/i)?.[1] ?? haystack.match(/based on ([\d.,]+)/i)?.[1];
    const value = raw ? Number(raw.replace(/[.,]/g, "")) : Number.NaN;
    return Number.isFinite(value) && value > 0 ? value : undefined;
  })();

  const themes = NEGATIVE_THEMES.filter(([pattern]) => pattern.test(haystack)).map(([, theme]) => theme);
  const positiveThemes = POSITIVE_THEMES.filter(([pattern]) => pattern.test(haystack)).map(([, theme]) => theme);

  if (rating === undefined && !themes.length) return { ...base, error: "no rating in reader output" };
  return {
    ...base,
    ok: true,
    rating,
    reviewCount,
    themes,
    positiveThemes,
    sentiment: themes.length && !positiveThemes.length ? "negative" : themes.length ? "mixed" : "positive"
  };
}

/** Two review platforms through the reader, in parallel. */
export async function collectReputationViaReader(fetcher: typeof fetch, root: string, signal?: AbortSignal): Promise<ReviewSource[]> {
  const brand = root.split(".")[0];
  const slug = brand.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const sources: Array<[ReviewSource["id"], string, string]> = [
    ["trustpilot", "Trustpilot", `https://www.trustpilot.com/review/${root}`],
    ["trustpilot", "Trustpilot", `https://www.trustpilot.com/review/${slug}.com`],
    ["scamadviser", "ScamAdviser", `https://www.scamadviser.com/check-website/${root}`],
    ["casino-guru", "Casino Guru", `https://casino.guru/en/online-casinos/${slug}/`]
  ];
  const settled = await Promise.all(sources.map(async ([id, name, url]) => {
    const text = await readViaReader(fetcher, url, signal);
    return text ? reviewFromText(id, name, url, text) : ({ id, name, ok: false, error: "reader failed" } as ReviewSource);
  }));
  // Keep the first successful source per platform, so one brand does not get two
  // Trustpilot rows for .com and the bare domain.
  const byId = new Map<ReviewSource["id"], ReviewSource>();
  for (const source of settled) {
    if (!byId.get(source.id)?.ok) byId.set(source.id, source);
  }
  return [...byId.values()];
}

export async function collectReputation(
  fetcher: typeof fetch,
  root: string,
  signal?: AbortSignal,
  dataset?: ReviewDataset
): Promise<ReputationSummary> {
  const published = dataset?.brands?.[root];
  if (published && (published.rating || (published.negativeThemes?.length ?? 0) > 0 || published.source)) {
    return summariseReputation([publishedToSource(root, published)], root);
  }
  const brand = root.split(".")[0];
  const slug = brand.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const failed = (id: ReviewSource["id"], name: string) => (error: unknown): ReviewSource =>
    ({ id, name, ok: false, error: String(error).slice(0, 120) });

  const [guru, trustpilot, news, scamadviser] = await Promise.all([
    fetchPlatform(fetcher, REVIEW_PLATFORMS[0], slug, signal).catch(failed("casino-guru", "Casino Guru")),
    fetchPlatform(fetcher, REVIEW_PLATFORMS[1], slug, signal).catch(failed("trustpilot", "Trustpilot")),
    fetchNews(fetcher, brand, root, signal).catch(failed("news", "News coverage")),
    fetchScamAdviser(fetcher, root, signal).catch(failed("scamadviser", "ScamAdviser"))
  ]);
  return summariseReputation([guru, trustpilot, news, scamadviser], root);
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
    for (const theme of source.themes ?? []) negativeThemes.push(theme === "regulatory action" ? `${theme} (${source.name})` : `${theme} (${source.name})`);
    for (const theme of source.positiveThemes ?? []) positiveThemes.push(`${source.name}: ${theme}`);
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
