/**
 * Public casino catalogue.
 *
 * casino.ru publishes the largest Russian-language review index: several hundred
 * operator reviews with ratings, bonus sizes and complaint notes. Its robots.txt
 * only blocks /wp-admin, so a respectful read of the public index is allowed.
 *
 * The output is a *discovery* index, not regulator evidence: a catalogue listing
 * tells us that a brand is a known, reviewed operator, never that it is licensed.
 * Those claims stay in the registry files.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(ROOT, "public", "data", "catalog.json");
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const SOURCE = "https://casino.ru/";

const strip = (html) => html
  .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
  .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#8217;|&rsquo;/g, "'")
  .replace(/\s+/g, " ");

/** "4.7 из 5" / "4,7/5" / "рейтинг 4.7" */
const parseRating = (text) => {
  const match = text.match(/(\d(?:[.,]\d)?)\s*(?:\/|из)\s*5/i) ?? text.match(/рейтинг[^0-9]{0,12}(\d(?:[.,]\d)?)/i);
  if (!match) return undefined;
  const value = Number(match[1].replace(",", "."));
  return value >= 1 && value <= 5 ? Math.round(value * 20) : undefined;
};

async function fetchIndex() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const response = await fetch(SOURCE, { headers: { "User-Agent": UA, Accept: "text/html" }, signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The index links reviews as /<slug>/ or /casino-<slug>/. Each card carries the
 * operator name and often a rating plus the advertised bonus.
 */
function parseCards(html) {
  const cards = new Map();
  const anchors = [...html.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]{0,400}?)<\/a>/gi)];
  for (const [, href, inner] of anchors) {
    if (!href || /^\/(?:wp-|tag|category|author|page|assets|feed|forums|vse-bonusy|onlinecasino|litsenzionnye|nadezhnye)/i.test(href)) continue;
    const slugMatch = href.match(/^\/([a-z0-9-]{3,40})\/$/i) ?? href.match(/^\/casino-([a-z0-9-]{3,40})\/$/i);
    if (!slugMatch) continue;
    const name = strip(inner).trim();
    if (name.length < 3 || name.length > 60) continue;
    if (/^(читать|подробнее|обзор|все казино|ещё|еще|перейти|играть)$/i.test(name)) continue;
    const slug = slugMatch[1];
    if (cards.has(slug)) continue;
    // Grab a little surrounding context for rating and bonus text.
    const position = html.indexOf(href);
    const context = strip(html.slice(Math.max(0, position - 300), position + 1200));
    cards.set(slug, {
      slug,
      name,
      url: new URL(href, SOURCE).toString(),
      rating: parseRating(context),
      bonusHint: context.match(/(\d[\d\s]{0,7}(?:₽|руб|\$|€)|бонус[^.]{0,60})/i)?.[0]?.slice(0, 80)
    });
  }
  return [...cards.values()];
}

async function main() {
  let html;
  try {
    html = await fetchIndex();
  } catch (error) {
    console.error("catalogue unavailable:", error.message);
    process.exitCode = 1;
    return;
  }
  const cards = parseCards(html);
  if (cards.length < 20) {
    console.error(`catalogue parse produced only ${cards.length} entries — keeping the previous file`);
    process.exitCode = 1;
    return;
  }

  // Enrich with registry brand matches so the client can jump straight to licences.
  let registry;
  try { registry = JSON.parse(await readFile(resolve(ROOT, "public", "data", "registry.json"), "utf8")); } catch { /* optional */ }
  const licensed = new Map();
  for (const licence of registry?.licences ?? []) {
    for (const domain of licence.domains ?? []) licensed.set(String(domain).split(".")[0].toLowerCase(), licence.regulator);
    for (const trading of licence.tradingNames ?? []) licensed.set(String(trading).toLowerCase().replace(/[^a-z0-9]/g, ""), licence.regulator);
  }
  for (const card of cards) {
    const key = card.slug.replace(/^casino-/, "").replace(/-/g, "");
    card.licensedBy = licensed.get(key) ?? licensed.get(card.slug) ?? null;
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    source: SOURCE,
    note: "Discovery index of publicly reviewed casino brands. A listing means the brand is widely known and reviewed — not that it is licensed. Licence evidence lives in registry.json.",
    entries: cards.sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0))
  };
  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(payload, null, 0));
  const rated = cards.filter((card) => card.rating).length;
  const matched = cards.filter((card) => card.licensedBy).length;
  console.log(`catalogue: ${cards.length} brands (${rated} rated, ${matched} matched to a register)`);
}

main().catch((error) => {
  console.error("catalogue sync failed:", error.message);
  process.exitCode = 1;
});
