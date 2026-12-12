/**
 * Finds the real casino review index structure on casino.ru and dry-runs the
 * catalogue parser on it, so the parser can be fixed from one probe run.
 */
import { mkdir, writeFile } from "node:fs/promises";

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const pages = [
  ["index", "https://casino.ru/onlinecasino/"],
  ["index2", "https://casino.ru/onlinecasino/page/2/"],
  ["review", "https://casino.ru/casino-volk/"],
  ["sitemap", "https://casino.ru/sitemap.xml"],
  ["wpsitemap", "https://casino.ru/wp-sitemap.xml"],
  ["sitemapindex", "https://casino.ru/sitemap_index.xml"]
];

const get = async (url) => {
  const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html,application/xml,*/*" }, redirect: "follow", signal: AbortSignal.timeout(25_000) });
  const body = await response.text();
  return { status: response.status, finalUrl: response.url, body };
};

/** Rough dry run: split on affiliate /go/ links (one per card) and read the card text. */
function dryRun(html) {
  const parts = html.split(/casino\.ru\/go\//i);
  const cards = [];
  for (const part of parts.slice(1)) {
    const chunk = part.slice(0, 6000);
    const review = chunk.match(/href="https:\/\/casino\.ru\/(casino-[a-z0-9-]{2,60})\/"[^>]*>([\s\S]{0,160}?)<\/a>/i);
    const portal = chunk.replace(/<[^>]+>/g, " ").match(/Оценка портала\s*([0-9][.,][0-9])\s*(?:\/\s*5|из\s*5)?/i);
    const users = chunk.replace(/<[^>]+>/g, " ").match(/Рейтинг пользователей\s*([0-9][.,][0-9])/i);
    if (!review) continue;
    cards.push({ slug: review[1], name: review[2].replace(/<[^>]+>/g, " ").trim().slice(0, 40), portal: portal?.[1] ?? null, users: users?.[1] ?? null });
  }
  return cards;
}

const results = {};
for (const [name, url] of pages) {
  try {
    const { status, finalUrl, body } = await get(url);
    const isSitemap = /xml/.test(name);
    const casinoUrls = [...new Set([...body.matchAll(/https?:\/\/casino\.ru\/(?:casino-)[a-z0-9-]{2,60}\/?/gi)].map((m) => m[0]))];
    const cards = isSitemap ? [] : dryRun(body);
    const goIndex = body.indexOf("casino.ru/go/");
    results[name] = {
      status,
      finalUrl,
      bytes: body.length,
      casinoUrlCount: casinoUrls.length,
      casinoUrls: casinoUrls.slice(0, 12),
      dryRunCount: cards.length,
      dryRunWithRating: cards.filter((card) => card.portal || card.users).length,
      dryRunSample: cards.slice(0, 6),
      pageLinks: [...new Set([...body.matchAll(/href="(https:\/\/casino\.ru\/onlinecasino\/page\/\d+\/?)"/gi)].map((m) => m[1]))].slice(0, 5),
      markup: goIndex > 0 ? body.slice(Math.max(0, goIndex - 900), goIndex + 1500).replace(/\s+/g, " ") : null
    };
  } catch (error) {
    results[name] = { error: String(error).slice(0, 140) };
  }
}

await mkdir("public/data", { recursive: true });
await writeFile("public/data/casinoru-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));

for (const [name, value] of Object.entries(results)) {
  console.log("==", name, value.status ?? value.error, `${value.bytes ?? 0}B`, "casino urls:", value.casinoUrlCount ?? "-", "cards:", value.dryRunCount ?? "-", "rated:", value.dryRunWithRating ?? "-");
  if (value.dryRunSample?.length) console.log("   sample:", JSON.stringify(value.dryRunSample.slice(0, 3)).slice(0, 260));
  if (value.pageLinks?.length) console.log("   pages:", value.pageLinks.join(" "));
  if (value.casinoUrls?.length) console.log("   urls:", value.casinoUrls.slice(0, 5).join(" "));
  if (value.markup) console.log("   markup:", value.markup.slice(0, 700));
}
