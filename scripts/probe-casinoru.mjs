/**
 * Dumps one card's markup from the casino.ru review index so the catalogue
 * parser can be written against the real structure instead of guesses.
 */
import { mkdir, writeFile } from "node:fs/promises";

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const URL_INDEX = "https://casino.ru/onlinecasino/";

const get = async (url) => {
  const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(25_000) });
  return { status: response.status, body: await response.text() };
};

const out = {};
try {
  const { status, body } = await get(URL_INDEX);
  const anchor = body.indexOf('href="https://casino.ru/casino-');
  // Which repeated containers wrap the cards?
  const classCounts = new Map();
  for (const match of body.matchAll(/class="([^"]{3,90})"/g)) {
    for (const token of match[1].split(/\s+/)) {
      if (!/(casino|card|item|rating|review|top)/i.test(token)) continue;
      classCounts.set(token, (classCounts.get(token) ?? 0) + 1);
    }
  }
  const repeated = [...classCounts.entries()].filter(([, count]) => count >= 5).sort((a, b) => b[1] - a[1]).slice(0, 25);
  // Widen to the nearest preceding opening of a repeated card container.
  const before = body.slice(Math.max(0, anchor - 2500), anchor + 4500);
  out.index = {
    status,
    bytes: body.length,
    anchorFound: anchor > 0,
    repeated,
    slice: before.replace(/\s+/g, " ").slice(0, 5200),
    ratingMarkers: [...new Set([...body.matchAll(/[^<>]{0,40}(?:Оценка портала|Рейтинг пользователей)[^<>]{0,40}/g)].map((match) => match[0].trim()))].slice(0, 6)
  };
} catch (error) {
  out.index = { error: String(error?.cause?.code ?? error).slice(0, 120) };
}

await mkdir("public/data", { recursive: true });
await writeFile("public/data/casinoru-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), results: out }, null, 2));
console.log("status", out.index?.status ?? out.index?.error, "bytes", out.index?.bytes, "anchor", out.index?.anchorFound);
console.log("repeated:", (out.index?.repeated ?? []).map(([name, count]) => `${name}×${count}`).join(" "));
console.log("ratings:", (out.index?.ratingMarkers ?? []).join(" | ").slice(0, 300));
console.log("SLICE:", out.index?.slice?.slice(0, 3000));

// --- v4: exact container tag + a rating-star window -------------------------
{
  const { readFile } = await import("node:fs/promises");
  const html = await (await fetch(URL_INDEX, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(25_000) })).text();
  const container = html.match(/<[a-z]+[^>]*class="[^"]*\bcasinos-item\b[^"]*"[^>]*>/i)?.[0] ?? null;
  const starIndex = html.indexOf("casinos-item__rating-star");
  const starWindow = starIndex > 0 ? html.slice(Math.max(0, starIndex - 2600), starIndex + 700).replace(/\s+/g, " ") : null;
  const dataNames = (html.match(/data-casinoname="[^"]+"/gi) ?? []).length;
  const portalRatings = (html.match(/Оценка портала/g) ?? []).length;
  const userRatings = (html.match(/Рейтинг пользователей/g) ?? []).length;
  const licenceNotes = (html.match(/лицензи/gi) ?? []).length;
  const probe = JSON.parse(await readFile("public/data/casinoru-probe.json", "utf8"));
  probe.results.structure = { container, dataNames, portalRatings, userRatings, licenceNotes, starWindow };
  const { writeFile } = await import("node:fs/promises");
  await writeFile("public/data/casinoru-probe.json", JSON.stringify(probe, null, 2));
  console.log("CONTAINER:", container);
  console.log("counts: dataNames", dataNames, "portal", portalRatings, "users", userRatings, "licence", licenceNotes);
  console.log("STAR:", (starWindow ?? "").slice(0, 2600));
}

// --- v5: first card markup + dry run of the catalogue parser ---------------
{
  const { readFile, writeFile } = await import("node:fs/promises");
  const indexHtml = await (await fetch(URL_INDEX, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(25_000) })).text();
  const start = indexHtml.search(/<div[^>]*\bclass="[^"]*\bcasinos-item\b[^"]*"[^>]*>/i);
  const cardHtml = start > 0 ? indexHtml.slice(start, start + 7000) : null;
  const probe = JSON.parse(await readFile("public/data/casinoru-probe.json", "utf8"));
  probe.results.card = cardHtml ? cardHtml.replace(/\s+/g, " ").slice(0, 6500) : null;
  await writeFile("public/data/casinoru-probe.json", JSON.stringify(probe, null, 2));
  console.log("CARD:", (cardHtml ?? "none").replace(/\s+/g, " ").slice(0, 3000));
}
