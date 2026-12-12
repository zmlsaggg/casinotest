/**
 * Public casino catalogue.
 *
 * casino.ru publishes the largest Russian-language operator review index:
 * ~19 paginated pages of reviews with a portal rating, a user rating, a bonus
 * headline, a licence note and an outbound review link. Its robots.txt only
 * blocks /wp-admin, so a respectful read of the public index is allowed.
 *
 * The output is a *discovery* index, not regulator evidence: a catalogue
 * listing tells us that a brand is a known, reviewed operator, never that it
 * is licensed. Licence claims stay in the registry files.
 *
 * Parser contract (verified against the live markup, 2026-12):
 *   <div class="casinos-item casinos-item--default"   one card (40 per page)
 *     data-cid="5756" id="casino-5756"                  internal ids
 *     data-casinoname="Покердом"                       operator name (inside)
 *     href="https://casino.ru/casino-<slug>/"          review page + title
 *     "Оценка портала 5 / 5" / "Рейтинг пользователей 4.9 / 5"
 *     "- есть лицензия Кюрасао"                        licence note
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(ROOT, "public", "data", "catalog.json");
const REPORT = resolve(ROOT, "public", "data", "catalog-report.json");
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const INDEX = "https://casino.ru/onlinecasino/";
const MAX_PAGES = 20;

const strip = (html) => html
  .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
  .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#8217;|&rsquo;/g, "'")
  .replace(/\s+/g, " ");

let report = { startedAt: new Date().toISOString(), pages: 0, cards: 0, rated: 0, withLicence: 0, matched: 0, sample: [], errors: [] };
const writeReport = async () => {
  try {
    await mkdir(dirname(REPORT), { recursive: true });
    await writeFile(REPORT, JSON.stringify(report, null, 2));
  } catch { /* diagnostics only */ }
};

/**
 * casino.ru names 136 of 744 brands in Cyrillic ("Драгон Мани", "Покердом"), while
 * domains are always Latin. A slug built from the Russian name would never match
 * dragon-money.com, so every entry also ships a Latin alias set produced here.
 */
const TRANSLIT = { а:"a", б:"b", в:"v", г:"g", д:"d", е:"e", ё:"e", ж:"zh", з:"z", и:"i", й:"i", к:"k", л:"l", м:"m", н:"n", о:"o", п:"p", р:"r", с:"s", т:"t", у:"u", ф:"f", х:"kh", ц:"ts", ч:"ch", ш:"sh", щ:"shch", ъ:"", ы:"y", ь:"", э:"e", ю:"yu", я:"ya" };
const translit = (value) => String(value ?? "").toLowerCase().split("").map((character) => TRANSLIT[character] ?? character).join("");
const aliases = (name, slug) => [...new Set([
  translit(name).replace(/[^a-z0-9]/g, ""),
  translit(name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
  String(slug).replace(/^casino-/, "").replace(/-casino$/, ""),
  String(slug).replace(/^casino-/, "").replace(/-casino$/, "").replace(/-/g, "")
].filter((value) => value.length >= 3))];

const decode = (value) => String(value ?? "")
  .replace(/&quot;/g, '"').replace(/&#039;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").trim();

/** "4,9 / 5" → 98 (a 0-100 scale, the app's native rating unit). */
const toHundred = (value) => {
  const number = Number(String(value).replace(",", "."));
  if (!Number.isFinite(number) || number < 1 || number > 5) return undefined;
  return Math.round(number * 20);
};

/**
 * Licence note in a card. casino.ru writes it as a bullet in the pros/cons
 * list: "есть лицензия Кюрасао", "казино работает по лицензии регулятора из
 * Анжуана", "подтвержденная лицензия Анжуана". It is a catalogue *claim*; the
 * register check stays authoritative.
 */
const LICENCE_PATTERNS = [
  /лицензи\w*\s+(?:регулятор\w*\s+(?:из|в)\s+)?([А-ЯЁA-Z][А-ЯЁа-яёA-Za-z-]+)/i,
  /(Кюрасао|Анжуан\w*|Мальт\w*|Гибралтар\w*|Канза\w*|Олдерни|Мэн\w*)/i
];
const REGULATOR_ALIASES = [
  [/кюрасао/i, "Curaçao"],
  [/анжуан/i, "Anjouan"],
  [/мальт/i, "Malta"],
  [/гибралтар/i, "Gibraltar"],
  [/канза/i, "Kahnawake"],
  [/олдерни/i, "Alderney"],
  [/мэн/i, "Isle of Man"]
];
function licenceFrom(body, text) {
  const items = [...body.matchAll(/<li\b[^>]*>([\s\S]{0,220}?)<\/li>/gi)].map((match) => strip(match[1]));
  const bullets = items.filter((item) => /лицензи/i.test(item) && item.length < 200);
  const source = bullets[0] ?? (text.match(/[^.]{0,80}лицензи[^.]{0,80}/i)?.[0] ?? "");
  if (!source || !/лицензи/i.test(source)) return null;
  for (const [pattern, label] of REGULATOR_ALIASES) if (pattern.test(source)) return label;
  const named = source.match(LICENCE_PATTERNS[0])?.[1];
  return named ? named.replace(/\s+/g, " ").trim() : null;
}

async function fetchPage(page) {
  const url = page === 1 ? INDEX : `${INDEX}page/${page}/`;
  const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status} on ${url}`);
  return { url, html: await response.text() };
}

/**
 * Cards are siblings, so splitting on the container class is far more robust
 * than anchoring on anchors: every card starts a new chunk.
 */
function parseCards(html) {
  const cards = [];
  const chunks = html.split(/<div[^>]*\bclass="[^"]*\bcasinos-item\b[^"]*"[^>]*>/i).slice(1);
  for (const chunk of chunks) {
    const body = chunk.slice(0, 20_000);
    const text = strip(body);
    // Review URLs come in two shapes: /casino-<name>/ and /<name>-casino/.
    // Anything else on the domain (otzyvy-, bonusy-, go/, onlinecasino/) is not a review.
    const anchors = [...body.matchAll(/<a\b([^>]*)>([\s\S]{0,200}?)<\/a>/gi)]
      .map((match) => ({ attrs: match[1], inner: match[2] }))
      .filter((anchor) => /href="https:\/\/casino\.ru\/[a-z0-9-]{3,60}\//i.test(anchor.attrs))
      .map((anchor) => ({ ...anchor, slug: (anchor.attrs.match(/href="https:\/\/casino\.ru\/([a-z0-9-]{3,60})\//i)?.[1] ?? "") }))
      .filter((anchor) => anchor.slug && !/^(?:go|otzyvy|bonusy|onlinecasino|vse|rejting|onlajn|wp-|tag|category|author|page|assets|feed|forums|litsenzionnye|nadezhnye)/i.test(anchor.slug))
      .filter((anchor) => /(?:^casino-[a-z0-9-]{2,}|^[a-z0-9-]{2,}-casino)$/i.test(anchor.slug));
    if (!anchors.length) continue;
    const slug = anchors[0].slug;
    const titled = anchors.find((anchor) => /casinos-item__title|item-title/i.test(anchor.attrs) && strip(anchor.inner).length >= 2);
    const imgAlt = body.match(/<img\b[^>]*\balt="([^"]{2,60})"[^>]*>/i)?.[1];
    const name = decode(
      titled ? strip(titled.inner)
        : anchors.map((anchor) => strip(anchor.inner)).find((value) => value.length >= 2 && value.length <= 60)
        ?? imgAlt
        ?? body.match(/data-casinoname="([^"]{2,60})"/)?.[1]
        ?? ""
    ).replace(/\s+/g, " ").trim();
    if (!name || name.length < 2 || name.length > 60) continue;
    if (/^(обзор|подробнее|играть|получить|бонус|отзывы)$/i.test(name)) continue;
    // Portal rating sits next to "Оценка портала", the crowd rating next to "Рейтинг пользователей".
    const portal = toHundred(text.match(/Оценка портала\s*(\d(?:[.,]\d)?)\s*\/\s*5/i)?.[1]);
    const users = toHundred(text.match(/Рейтинг пользователей\s*(\d(?:[.,]\d)?)\s*\/\s*5/i)?.[1]);
    const reviewsCount = body.match(/count-comments[^>]*>\s*(\d{1,6})/i)?.[1] ?? text.match(/Отзывы\s*(\d{1,6})/i)?.[1];
    const reviews = Number(reviewsCount) || undefined;
    const licenceHint = licenceFrom(body, text);
    const bonusHint = text.match(/(?:Промокод на |Бонус )([^•|]{3,70})/i)?.[1]?.trim();
    const country = body.match(/data-casino-country="([^"]+)"/i)?.[1] ?? body.match(/country\/([a-z]{2})\.(?:svg|png)/i)?.[1];
    cards.push({
      slug,
      name,
      aliases: aliases(name, slug),
      url: `https://casino.ru/${slug}/`,
      rating: portal ?? users,
      portalRating: portal,
      userRating: users,
      reviews,
      licenceHint: licenceHint ?? null,
      bonusHint: (() => {
        const clean = decode(String(bonusHint ?? "").split("<")[0]).replace(/\bCAS1?INORU\b/gi, "").replace(/\s+/g, " ").trim().slice(0, 80);
        return clean || undefined;
      })(),
      country: country ? String(country).toUpperCase() : undefined
    });
  }
  return cards;
}

/** How many index pages exist? Read the highest /page/N/ link, bounded by MAX_PAGES. */
function lastPage(html) {
  const pages = [...html.matchAll(/onlinecasino\/page\/(\d+)\//g)].map((match) => Number(match[1]));
  return Math.min(MAX_PAGES, Math.max(1, ...pages));
}

async function main() {
  const first = await fetchPage(1).catch((error) => {
    console.error("catalogue unavailable:", error.message);
    return undefined;
  });
  if (!first) {
    process.exitCode = 1;
    return;
  }
  const pages = lastPage(first.html);
  const bySlug = new Map();
  for (const card of parseCards(first.html)) bySlug.set(card.slug, card);
  for (let page = 2; page <= pages; page += 1) {
    try {
      const { html } = await fetchPage(page);
      for (const card of parseCards(html)) if (!bySlug.has(card.slug)) bySlug.set(card.slug, card);
    } catch (error) {
      console.warn(`page ${page} skipped:`, error.message);
    }
  }
  const cards = [...bySlug.values()];
  report.pages = pages;
  report.cards = cards.length;
  report.sample = cards.slice(0, 6).map((card) => ({ slug: card.slug, name: card.name, rating: card.rating, licenceHint: card.licenceHint }));

  // A correct parse has names with letters, ratings and licence notes. A wrong
  // parse (blog anchors, menus) does not: refuse to overwrite a good file then.
  const rated = cards.filter((card) => card.rating).length;
  const withLicence = cards.filter((card) => card.licenceHint).length;
  if (cards.length < 20 || rated < cards.length * 0.5 || withLicence < 8) {
    report.errors.push(`parse looks wrong: ${cards.length} cards, ${rated} rated, ${withLicence} with licence note`);
    report.rated = rated;
    report.withLicence = withLicence;
    await writeReport();
    console.error(`catalogue parse looks wrong: ${cards.length} cards, ${rated} rated, ${withLicence} with licence note — keeping the previous file`);
    process.exitCode = 1;
    return;
  }

  // Cross-match against the regulator registers so a consumer can jump straight
  // from "reviewed brand" to "licence record".
  let registry;
  try { registry = JSON.parse(await readFile(resolve(ROOT, "public", "data", "registry.json"), "utf8")); } catch { /* optional */ }
  const byCore = new Map();
  const core = (value) => String(value ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  for (const licence of registry?.licences ?? []) {
    for (const domain of licence.domains ?? []) {
      const key = core(String(domain).split(".")[0]);
      if (key.length >= 4 && !byCore.has(key)) byCore.set(key, licence);
    }
    for (const trading of licence.tradingNames ?? []) {
      const key = core(trading);
      if (key.length >= 4 && !byCore.has(key)) byCore.set(key, licence);
    }
  }
  for (const card of cards) {
    const key = core(card.slug.replace(/^casino-/, ""));
    const licence = byCore.get(key)
      ?? (core(card.name).length >= 4 ? byCore.get(core(card.name)) : undefined)
      ?? (key.startsWith("casino") && key.length > 4 ? byCore.get(key.slice(6)) : undefined);
    card.licensedBy = licence?.regulator ?? null;
    if (licence) card.licenceNumber = licence.licenceNumber || undefined;
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    source: INDEX,
    note: "Discovery index of publicly reviewed casino brands with the review portal's own ratings. A listing means the brand is widely known and reviewed — never that it is licensed. Licence evidence lives in registry.json.",
    entries: cards.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
  };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(payload, null, 0));
  const matched = cards.filter((card) => card.licensedBy).length;
  report.rated = rated;
  report.withLicence = withLicence;
  report.matched = matched;
  report.finishedAt = new Date().toISOString();
  await writeReport();
  console.log(`catalogue: ${cards.length} brands from ${pages} pages (${rated} rated, ${withLicence} with licence note, ${matched} matched to a register)`);
}

export { parseCards, lastPage };

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error("catalogue sync failed:", error.message);
    process.exitCode = 1;
  });
}
