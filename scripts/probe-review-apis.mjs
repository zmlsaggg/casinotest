/** Finds a review endpoint that actually works from a browser (no API key). */
import { mkdir, writeFile } from "node:fs/promises";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const targets = [
  ["trustpilot-www", "https://www.trustpilot.com/review/stake.com", "text/html"],
  ["trustpilot-uk", "https://uk.trustpilot.com/review/stake.com", "text/html"],
  ["itchy-top100", "https://itchy.top/", "text/html"],
  ["casino-guru-api", "https://casino.guru/api/en/online-casinos/stake", "application/json"],
  ["askgamblers", "https://www.askgamblers.com/online-casinos/reviews/stake", "text/html"],
  ["casinoorg", "https://www.casino.org/reviews/stake/", "text/html"],
  ["lcb", "https://www.lcb.org/online-casinos/review/stake", "text/html"],
  ["casinomeister", "https://www.casinomeister.com/casino-reviews/stake/", "text/html"],
  ["wildjackpots", "https://www.wizardofodds.com/online-gambling/casino-reviews/stake/", "text/html"],
  ["duckduckgo-html", "https://html.duckduckgo.com/html/?q=stake.com+casino+review", "text/html"],
  ["duckduckgo-lite", "https://lite.duckduckgo.com/lite/?q=stake.com+casino+review", "text/html"],
  ["searx", "https://searx.be/search?q=stake.com&format=json", "application/json"],
  ["mojeek", "https://www.mojeek.com/search?q=stake.com+casino+review", "text/html"],
  ["brave-search-html", "https://search.brave.com/search?q=stake.com+casino", "text/html"],
  ["startpage", "https://www.startpage.com/sp/search?query=stake.com+casino", "text/html"],
  ["reddit-search", "https://www.reddit.com/search.json?q=stake.com&limit=10", "application/json"],
  ["yandex-suggest", "https://suggestqueries.google.com/complete/search?client=firefox&q=stake.com", "application/json"]
];

const results = {};
await Promise.all(targets.map(async ([name, url, accept]) => {
  const started = Date.now();
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: accept }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
    const body = await response.text();
    results[name] = {
      status: response.status,
      ms: Date.now() - started,
      bytes: body.length,
      cors: response.headers.get("access-control-allow-origin"),
      hasRatingPattern: /(trustscore|trust score|ratingValue|\d\.\d\s*out of|rated)\s*[:=]?\s*[\d.]/i.test(body),
      sample: body.replace(/\s+/g, " ").slice(0, 200)
    };
  } catch (error) {
    results[name] = { error: String(error).slice(0, 120), ms: Date.now() - started };
  }
}));

await mkdir("public/data", { recursive: true });
await writeFile("public/data/review-api-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
for (const [name, value] of Object.entries(results).sort()) {
  console.log(name.padEnd(20), String(value.status ?? "-").padEnd(4), `cors=${String(value.cors)}`.padEnd(12), `${value.bytes ?? 0}B`.padEnd(9), value.error ?? "");
}
