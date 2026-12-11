#!/usr/bin/env node
/**
 * Diagnostic probe for regulator endpoints that are not plain HTML.
 * Writes .sync-debug/probe.json (committed by the sync workflow) so endpoint
 * behaviour can be inspected without runner log access.
 */
import { mkdir, writeFile } from "node:fs/promises";

const BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const targets = [
  "https://www.spelinspektionen.se/api/export/licenseRegistryExcel",
  "https://www.spelinspektionen.se/api/licenseRegistry?licenseTypes=21&tab=2&page=1",
  "https://www.spelinspektionen.se/api/licenseRegistry/typeahead?query=leovegas",
  "https://www.spelinspektionen.se/sok-licens/",
  "https://www.spelinspektionen.se/licens-o-tillstand/licensregister/?licenseTypes=21&tab=2&page=1",
  "https://openovergokken.nl/kansspelwijzer/21",
  "https://openovergokken.nl/jsonapi",
  "https://openovergokken.nl/jsonapi/node/kansspelaanbieder?page[limit]=3",
  "https://openovergokken.nl/api/kansspelwijzer",
  "https://openovergokken.nl/sitemap.xml"
];

const results = {};
for (const url of targets) {
  const started = Date.now();
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    const response = await fetch(url, {
      headers: { "User-Agent": BROWSER_UA, Accept: "*/*", "Accept-Language": "sv,en;q=0.8,nl;q=0.7" },
      redirect: "follow",
      signal: controller.signal
    });
    clearTimeout(timer);
    const buffer = new Uint8Array(await response.arrayBuffer());
    const text = new TextDecoder("utf-8", { fatal: false }).decode(buffer.subarray(0, 200_000));
    results[url] = {
      status: response.status,
      type: response.headers.get("content-type"),
      bytes: buffer.byteLength,
      ms: Date.now() - started,
      sample: text.replace(/\s+/g, " ").slice(0, 600),
      markers: {
        hasProviders: /BetMGM|LeoVegas|bet365|vergunninghouder/i.test(text),
        hasHolderLinks: /licenshallare\/\?id=/.test(text),
        hasDomains: /\b[a-z0-9-]+\.(?:nl|se|com)\b/i.test(text),
        json: /^\s*[\[{]/.test(text.trim())
      }
    };
  } catch (error) {
    results[url] = { error: String(error).slice(0, 300), ms: Date.now() - started };
  }
}
await mkdir("public/data", { recursive: true });
await writeFile("public/data/regulator-probe.json", JSON.stringify(results, null, 2));
console.log(JSON.stringify(Object.fromEntries(Object.entries(results).map(([url, result]) => [url, { status: result.status, type: result.type, bytes: result.bytes, markers: result.markers, error: result.error }])), null, 2));
