/** Finds the real casino review index structure on casino.ru. */
import { mkdir, writeFile } from "node:fs/promises";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const pages = [
  ["home", "https://casino.ru/"],
  ["reviews", "https://casino.ru/onlajn-kazino/"],
  ["all", "https://casino.ru/vse-onlajn-kazino/"],
  ["reiting", "https://casino.ru/rejting-onlajn-kazino/"]
];
const results = {};
for (const [name, url] of pages) {
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(25_000) });
    const html = await response.text();
    const links = [...new Set([...html.matchAll(/href="(https?:\/\/casino\.ru\/[a-z0-9-]{3,40}\/)"/gi)].map((m) => m[1]))];
    // Cards usually carry a rating and a "Обзор" button; count those clusters.
    const ratingMatches = [...html.matchAll(/(\d[.,]\d)\s*(?:\/|из)\s*5/gi)].map((m) => m[0]);
    const classes = [...new Set([...html.matchAll(/class="([a-z0-9_-]*(?:casino|card|rating|review)[a-z0-9_-]*)"/gi)].map((m) => m[1]))].slice(0, 18);
    results[name] = {
      status: response.status, finalUrl: response.url, bytes: html.length,
      linkCount: links.length, links: links.slice(0, 18),
      ratingSamples: ratingMatches.slice(0, 8),
      classes,
      hasRatingWidget: /rating|рейтинг/i.test(html)
    };
  } catch (error) {
    results[name] = { error: String(error).slice(0, 120) };
  }
}
await mkdir("public/data", { recursive: true });
await writeFile("public/data/casinoru-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
for (const [name, v] of Object.entries(results)) {
  console.log("==", name, v.status ?? v.error, `${v.bytes ?? 0}B`, "links:", v.linkCount);
  console.log("   final:", String(v.finalUrl).slice(0, 70));
  console.log("   sample links:", (v.links ?? []).slice(0, 10).join(" ").slice(0, 300));
  console.log("   ratings:", (v.ratingSamples ?? []).join(", ").slice(0, 120));
  console.log("   classes:", (v.classes ?? []).join(" ").slice(0, 200));
}
