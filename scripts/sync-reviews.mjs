/**
 * Review collection pipeline.
 *
 * Review platforms (Casino Guru, Trustpilot, AskGamblers…) block browser origins
 * with CORS and block datacenter IPs with 403s, so a client-side fetch can never
 * be relied on. Instead the scheduled workflow collects what it can reach from CI
 * egress and commits the result as `public/data/reviews.json`, which the browser
 * loads like the regulator snapshot.
 *
 * The output is deliberately conservative:
 *   - `rating` is normalised to 0-100 regardless of the site's own scale
 *   - `negativeThemes` / `positiveThemes` come from documented complaint text
 *   - every entry keeps its `sourceUrl` and collection timestamp
 *   - operators with no coverage are written with `reviews: 0`, not omitted, so
 *     the app can tell "checked and nothing found" apart from "not checked"
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CACHE = resolve(ROOT, ".registry-cache", "reviews.json");
const OUT = resolve(ROOT, "public", "data", "reviews.json");
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const NEGATIVE_THEMES = [
  [/\b(not paid|no payout|payout (?:problem|issue|delay)|withdrawal (?:problem|issue|delay|refus)|refus(?:ed|ing) to pay|cannot withdraw|stuck withdrawal)/i, "withdrawal and payout complaints"],
  [/\b(complaint|dispute|confiscat|seiz(?:ed|ing) (?:funds|winnings))/i, "confiscated winnings and disputes"],
  [/\b(scam|fraud|fake|cheat(?:ed|ing)?|rigged|stole|stolen)/i, "fraud allegations"],
  [/\b(blocked account|account (?:closed|locked|blocked))/i, "account closures"],
  [/\b(fine|penalt|sanction|licence suspended|license suspended|revoked|blacklist)/i, "regulatory action"],
  [/\b(support (?:is )?(?:bad|poor)|no (?:response|reply) from support)/i, "support complaints"]
];

const POSITIVE_THEMES = [
  [/\b(fast|quick|instant|prompt) (?:payout|withdrawal|payment)/i, "fast withdrawals"],
  [/\b(recommended|trusted|legit|reliable|safe)\b/i, "positive reputation"],
  [/\b(good|great|excellent) (?:support|service|customer service)/i, "good support"]
];

const toText = (html) => html
  .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
  .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ");

/** Sources are tried in order; the first one that yields a rating or themes wins. */
const PLATFORMS = [
  {
    name: "Casino.org",
    urls: (slug) => [`https://www.casino.org/reviews/${slug}/`]
  },
  {
    name: "Casino.org alternative path",
    urls: (slug) => [`https://www.casino.org/reviews/${slug}-casino/`, `https://www.casino.org/reviews/${slug}-online-casino/`]
  },
  {
    name: "Casino Guru",
    urls: (slug) => [`https://casino.guru/en/online-casinos/${slug}/`, `https://casino.guru/ru/online-kazino/${slug}`]
  },
  {
    name: "Trustpilot",
    urls: (slug) => [`https://www.trustpilot.com/review/${slug}.com`, `https://uk.trustpilot.com/review/${slug}.com`]
  }
];

function parseRating(html, text) {
  let rating;
  let reviews;
  for (const block of html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(block[1]);
      const nodes = Array.isArray(parsed) ? parsed : [parsed];
      for (const node of nodes) {
        const aggregate = node?.aggregateRating ?? node?.["@graph"]?.find?.((entry) => entry?.aggregateRating)?.aggregateRating;
        const value = Number(aggregate?.ratingValue);
        const count = Number(aggregate?.reviewCount ?? aggregate?.ratingCount);
        if (Number.isFinite(value) && value > 0) {
          const scale = value <= 5 ? 20 : value <= 10 ? 10 : 1;
          rating = Math.min(100, Math.round(value * scale));
          if (Number.isFinite(count)) reviews = count;
        }
      }
    } catch { /* ignore malformed blocks */ }
  }
  if (rating === undefined) {
    const outOfTen = text.match(/(\d(?:\.\d)?)\s*(?:\/\s*10|out of 10)/i);
    const outOfFive = text.match(/(\d(?:\.\d)?)\s*(?:\/\s*5|out of 5|stars?)/i);
    const trustscore = text.match(/trustscore\s*[:\s](\d(?:\.\d)?)/i);
    // Require a plausible floor so stray UI text like "1/5 filters" cannot become a rating.
    const credible = (value, max) => {
      const number = Number(value);
      return Number.isFinite(number) && number >= 2.5 && number <= max;
    };
    if (outOfTen && credible(outOfTen[1], 10)) rating = Math.round(Number(outOfTen[1]) * 10);
    else if (trustscore && credible(trustscore[1], 5)) rating = Math.round(Number(trustscore[1]) * 20);
    else if (outOfFive && credible(outOfFive[1], 5)) rating = Math.round(Number(outOfFive[1]) * 20);
  }
  if (reviews === undefined) {
    // Only count explicit "N user reviews" / "N ratings" phrasing; a bare number
    // near the word "review" is usually a navigation counter.
    const count = text.match(/([\d,]{2,7})\s+(?:user\s+|player\s+|verified\s+)?(?:reviews?|ratings?)\b/i)?.[1]?.replace(/,/g, "");
    if (count && Number(count) >= 10 && Number(count) <= 2_000_000) reviews = Number(count);
  }
  return { rating: rating && rating > 0 && rating <= 100 ? rating : undefined, reviews };
}

async function fetchSource(platform, slug, signal) {
  for (const url of platform.urls(slug)) {
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": UA, Accept: "text/html" },
        redirect: "follow",
        signal
      });
      if (!response.ok) continue;
      const html = await response.text();
      if (html.length < 5_000) continue;
      const text = toText(html);
      if (/page not found|404 not found|couldn't find/i.test(text.slice(0, 400))) continue;
      const { rating, reviews } = parseRating(html, text);
      const negativeThemes = NEGATIVE_THEMES.filter(([pattern]) => pattern.test(text)).map(([, theme]) => theme);
      const positiveThemes = POSITIVE_THEMES.filter(([pattern]) => pattern.test(text)).map(([, theme]) => theme);
      if (rating === undefined && !negativeThemes.length && !reviews) continue;
      return { source: platform.name, url, rating, reviews, negativeThemes, positiveThemes };
    } catch { /* try the next URL */ }
  }
  return undefined;
}

/** Brands worth collecting: licensed-domain cores plus known large operators. */
async function loadBrands() {
  const registry = JSON.parse(await readFile(resolve(ROOT, "public", "data", "registry.json"), "utf8"));
  const GENERIC = new Set([
    "casino", "casinos", "bet", "bets", "slots", "poker", "games", "game", "play", "win", "wins",
    "online", "lucky", "spin", "spins", "vegas", "royal", "club", "grand", "star", "stars", "gold",
    "super", "mega", "best", "live", "777", "888", "world", "zone", "king", "queen", "luck", "gaming"
  ]);
  const curated = [
    "stake.com", "1xbet.com", "bet365.com", "roobet.com", "bitcasino.io", "duelbits.com",
    "betway.com", "casumo.com", "unibet.com", "pokerstars.com", "leovegas.com", "betmgm.com",
    "betsson.com", "jackpotjoy.com", "888casino.com", "williamhill.com", "betfair.com",
    "vavada.com", "pin-up.com", "mostbet.com", "melbet.com", "22bet.com", "bc.game",
    "betano.com", "betwinner.com", "megapari.com", "parimatch.com", "marathonbet.com",
    "royalvegas.com", "playamo.com", "joycasino.com", "mrgreen.com", "videoslots.com",
    "casinoroom.com", "leovegas.se", "unibet.nl", "betmgm.nl", "jackpotcity.com",
    "spinpalace.com", "rubyfortune.com", "captaincookscasino.com", "casinoland.com"
  ];
  // Curated high-traffic operators first: they are the ones users actually scan and
  // the ones review sites cover. Register domains follow as a long tail.
  const brands = new Map();
  for (const domain of curated) brands.set(domain.split(".")[0], domain);
  for (const licence of registry.licences ?? []) {
    for (const domain of licence.domains ?? []) {
      const core = String(domain).split(".")[0].toLowerCase();
      if (core.length < 4 || GENERIC.has(core) || brands.has(core)) continue;
      brands.set(core, domain);
    }
  }
  // The review catalogue covers the big Russian-facing brands (Pokerdom, 1win,
  // Vavada…) that the register domains never include, because those brands run on
  // offshore licences no register publishes. Without this, "reviews unavailable"
  // was the normal answer for exactly the operators players ask about.
  let catalog;
  try { catalog = JSON.parse(await readFile(resolve(ROOT, "public", "data", "catalog.json"), "utf8")); } catch { catalog = undefined; }
  for (const entry of catalog?.entries ?? []) {
    const core = String(entry.slug ?? "").replace(/^casino-/, "").replace(/-casino$/, "").replace(/-/g, "");
    const display = String(entry.name ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    for (const candidate of [core, display]) {
      if (candidate.length < 4 || GENERIC.has(candidate) || brands.has(candidate)) continue;
      // The review sites slug a brand by its Latin name; the catalogue doesn't
      // publish a domain, so the curated ".com" guess is the only lookup key.
      brands.set(candidate, `${candidate}.com`);
    }
  }
  return brands;
}

async function main() {
  const limit = Number(process.env.REVIEW_BRAND_LIMIT ?? 1100);
  const concurrency = Number(process.env.REVIEW_CONCURRENCY ?? 5);
  const budgetMs = Number(process.env.REVIEW_BUDGET_MS ?? 12 * 60_000);
  const deadline = Date.now() + budgetMs;

  let previous = {};
  try { previous = JSON.parse(await readFile(CACHE, "utf8")); } catch { /* first run */ }

  const brands = await loadBrands();
  const entries = [...brands.entries()].slice(0, limit);
  const reviews = { ...previous };

  let cursor = 0;
  let checked = 0;
  const worker = async () => {
    while (cursor < entries.length) {
      if (Date.now() > deadline) return;
      const [slug, domain] = entries[cursor++];
      // Refresh weekly: review pages change slowly and rate limits are real.
      const existing = reviews[domain];
      if (existing && Date.now() - Date.parse(existing.checkedAt) < 7 * 86_400_000) { checked++; continue; }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20_000);
      try {
        let hit;
        for (const platform of PLATFORMS) {
          hit = await fetchSource(platform, slug, controller.signal);
          if (hit) break;
        }
        reviews[domain] = hit
          ? { ...hit, checkedAt: new Date().toISOString() }
          : { source: null, rating: null, reviews: 0, negativeThemes: [], positiveThemes: [], checkedAt: new Date().toISOString() };
        checked++;
      } catch {
        /* leave the previous entry untouched */
      } finally {
        clearTimeout(timer);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));

  const payload = {
    generatedAt: new Date().toISOString(),
    note: "Collected from public review platforms by the scheduled workflow. Ratings are normalised to 0-100. Absence of an entry means 'not yet collected', not 'no reviews'.",
    brands: reviews
  };
  await mkdir(dirname(OUT), { recursive: true });
  await mkdir(dirname(CACHE), { recursive: true });
  await writeFile(OUT, JSON.stringify(payload, null, 0));
  await writeFile(CACHE, JSON.stringify(reviews, null, 0));

  const withRating = Object.values(reviews).filter((entry) => entry.rating).length;
  console.log(`reviews: ${checked} brands considered, ${Object.keys(reviews).length} stored, ${withRating} with a published rating`);
}

main().catch((error) => {
  console.error("review collection failed:", error.message);
  process.exitCode = 1;
});
