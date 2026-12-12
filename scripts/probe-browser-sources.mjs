/**
 * Probes the third-party endpoints the browser build calls directly.
 * Run in CI (GitHub runners have open egress) to confirm CORS + shape before
 * shipping. Writes a machine-readable summary for commit-based diagnostics.
 */
import { mkdir, writeFile } from "node:fs/promises";

const UA = "Mozilla/5.0 (compatible; SlotVerifier/3.0; +https://github.com/zmlsaggg/casinotest)";
const ORIGIN = "https://zmlsaggg.github.io";

const targets = [
  ["casino-guru", "https://casino.guru/en/online-casinos/stake/", "text/html"],
  ["casino-guru-alt", "https://casino.guru/en/online-casinos/leovegas/", "text/html"],
  ["bing-news-rss", "https://www.bing.com/news/search?q=%22stake%22%20casino&format=rss", "application/rss+xml"],
  ["wayback", "https://archive.org/wayback/available?url=stake.com", "application/json"],
  ["scamadviser", "https://www.scamadviser.com/check-website/stake.com", "text/html"],
  ["tranco", "https://tranco-list.eu/api/ranks/domain/stake.com", "application/json"],
  ["rdap", "https://rdap.org/domain/stake.com", "application/ld+json"]
];

const results = {};
for (const [name, url, accept] of targets) {
  const started = Date.now();
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: accept }, redirect: "follow", signal: AbortSignal.timeout(25_000) });
    const body = await response.text();
    results[name] = {
      status: response.status,
      ok: response.ok,
      ms: Date.now() - started,
      bytes: body.length,
      cors: response.headers.get("access-control-allow-origin"),
      type: response.headers.get("content-type"),
      sample: body.replace(/\s+/g, " ").slice(0, 260)
    };
    // Look for the fields the client parser needs.
    if (name === "casino-guru") {
      results[name].hasAggregateRating = /aggregateRating/.test(body);
      results[name].hasComplaints = /complaint/i.test(body);
      results[name].ratingSample = (body.match(/"ratingValue"\s*:\s*"?([\d.]+)/) ?? [])[1] ?? null;
    }
    if (name === "bing-news-rss") results[name].items = (body.match(/<item>/g) ?? []).length;
    if (name === "wayback") results[name].snapshot = /closest/.test(body);
  } catch (error) {
    results[name] = { error: String(error).slice(0, 200), ms: Date.now() - started };
  }
}

await mkdir("public/data", { recursive: true });
await writeFile("public/data/browser-source-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), origin: ORIGIN, results }, null, 2));
for (const [name, value] of Object.entries(results)) {
  console.log(name.padEnd(18), value.status ?? "-", value.error ? `ERR ${value.error.slice(0, 60)}` : `${value.bytes}B cors=${value.cors ?? "none"}`);
}
