/**
 * Which keyless CORS proxies can a browser actually use?
 *
 * The aim is to run this site with no backend at all. DNS, RDAP, Tranco, Wayback
 * and OpenPhish answer with `Access-Control-Allow-Origin: *` already; the two
 * holes are review platforms and the submitted page's HTML, which send no CORS
 * headers. Free public proxies can fill those holes if any of them still work.
 *
 * Every candidate is checked against two real targets (a review platform and a
 * casino page) and must return CORS headers plus recognisable content. A proxy
 * that answers 200 with an error page is not usable.
 */
import { writeFile } from "node:fs/promises";

const ORIGIN = "https://zmlsaggg.github.io";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const targets = {
  review: "https://casino.guru/en/online-casinos/stake/",
  page: "https://stake.com/",
  trustpilot: "https://www.trustpilot.com/review/stake.com"
};

const proxies = [
  ["allorigins-raw", (url) => `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`],
  ["allorigins-get", (url) => `https://api.allorigins.win/get?url=${encodeURIComponent(url)}`],
  ["codetabs", (url) => `https://api.codetabs.com/v1/proxy/?quest=${encodeURIComponent(url)}`],
  ["corsproxy-io", (url) => `https://corsproxy.io/?url=${encodeURIComponent(url)}`],
  ["corsfix", (url) => `https://proxy.corsfix.com/?${url}`],
  ["cors-lol", (url) => `https://api.cors.lol/?url=${encodeURIComponent(url)}`],
  ["cors-eu-org", (url) => `https://cors.eu.org/${url}`],
  ["test-cors-workers", (url) => `https://test.cors.workers.dev/?${url}`],
  ["thingproxy", (url) => `https://thingproxy.freeboard.io/fetch/${url}`],
  ["whateverorigin", (url) => `https://www.whateverorigin.org/get?url=${encodeURIComponent(url)}`],
  ["jina-reader", (url) => `https://r.jina.ai/${url}`]
];

/** Content that proves the proxy fetched the real page, not an error screen. */
const looksLike = {
  review: /casino\.guru|stake/i,
  page: /stake|<html|<!doctype/i,
  trustpilot: /trustpilot|stake|review/i
};

const results = {};
for (const [name, build] of proxies) {
  const perTarget = {};
  await Promise.all(Object.entries(targets).map(async ([kind, target]) => {
    const started = Date.now();
    try {
      const response = await fetch(build(target), {
        redirect: "follow",
        signal: AbortSignal.timeout(25_000),
        headers: { Origin: ORIGIN, Accept: "*/*", "User-Agent": UA }
      });
      const body = await response.text();
      const cors = response.headers.get("access-control-allow-origin");
      perTarget[kind] = {
        status: response.status,
        ms: Date.now() - started,
        bytes: body.length,
        cors,
        corsOk: ["*", ORIGIN].includes(cors ?? ""),
        contentOk: response.ok && body.length > 2_000 && looksLike[kind].test(body.slice(0, 40_000)),
        sample: body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 80)
      };
    } catch (error) {
      perTarget[kind] = { error: String(error).slice(0, 100), ms: Date.now() - started, corsOk: false, contentOk: false };
    }
  }));
  const usable = Object.values(perTarget).filter((entry) => entry.corsOk && entry.contentOk).length;
  results[name] = { usable, targets: perTarget };
  const status = Object.entries(perTarget).map(([kind, value]) => `${kind}=${value.status ?? "err"}${value.corsOk ? "+cors" : ""}${value.contentOk ? "+ok" : ""}`).join(" ");
  console.log(`${name.padEnd(20)} ${usable ? `${usable} USABLE` : "unusable".padEnd(10)} ${status}`);
}

await writeFile("public/data/cors-proxy-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), origin: ORIGIN, results }, null, 2));

const winners = Object.entries(results).filter(([, value]) => value.usable > 0).map(([name]) => name);
console.log(`\nusable proxies: ${winners.length ? winners.join(", ") : "none"}`);
