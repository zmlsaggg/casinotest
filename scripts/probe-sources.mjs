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
// XLSX internal names + samples (Swedish export)
try {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40_000);
  const response = await fetch("https://www.spelinspektionen.se/api/export/licenseRegistryExcel", {
    headers: { "User-Agent": BROWSER_UA, Accept: "*/*" },
    signal: controller.signal
  });
  clearTimeout(timer);
  const buffer = new Uint8Array(await response.arrayBuffer());
  const { inflateRawSync } = await import("node:zlib");
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let end = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 66_000); i--) if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  const names = [];
  if (end !== -1) {
    const count = view.getUint16(end + 10, true);
    let offset = view.getUint32(end + 16, true);
    for (let i = 0; i < count; i++) {
      if (view.getUint32(offset, true) !== 0x02014b50) break;
      const nameLength = view.getUint16(offset + 28, true);
      names.push(new TextDecoder().decode(buffer.subarray(offset + 46, offset + 46 + nameLength)));
      offset += 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    }
  }
  const readEntry = (name) => {
    let offset = view.getUint32(end + 16, true);
    const count = view.getUint16(end + 10, true);
    for (let i = 0; i < count; i++) {
      if (view.getUint32(offset, true) !== 0x02014b50) return undefined;
      const nameLength = view.getUint16(offset + 28, true);
      const localHeader = view.getUint32(offset + 42, true);
      const entryName = new TextDecoder().decode(buffer.subarray(offset + 46, offset + 46 + nameLength));
      if (entryName === name) {
        const method = view.getUint16(offset + 10, true);
        const compressedSize = view.getUint32(offset + 20, true);
        const localNameLength = view.getUint16(localHeader + 26, true);
        const localExtra = view.getUint16(localHeader + 28, true);
        const start = localHeader + 30 + localNameLength + localExtra;
        const compressed = buffer.subarray(start, start + compressedSize);
        return method === 0 ? new TextDecoder().decode(compressed) : new TextDecoder().decode(inflateRawSync(compressed));
      }
      offset += 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    }
    return undefined;
  };
  const sheetName = names.find((name) => /worksheets\/sheet1\.xml$/.test(name)) ?? names.find((name) => /worksheets\/.*\.xml$/.test(name));
  const sheet = sheetName ? readEntry(sheetName) : undefined;
  const shared = readEntry("xl/sharedStrings.xml");
  results["xlsx-inspection"] = {
    status: response.status,
    bytes: buffer.byteLength,
    names: names.slice(0, 20),
    sheetSample: sheet?.replace(/\s+/g, " ").slice(0, 2500),
    sharedSample: shared?.replace(/\s+/g, " ").slice(0, 1500)
  };
} catch (error) {
  results["xlsx-inspection"] = { error: String(error).slice(0, 300) };
}

// GGL whitelist markup inspection
try {
  const ggl = await fetch("https://www.gluecksspiel-behoerde.de/de/fuer-spielende/uebersicht-erlaubter-anbieter-whitelist", {
    headers: { "User-Agent": BROWSER_UA, Accept: "text/html" }
  });
  const html = await ggl.text();
  const index = html.search(/Aurora Alea|Aktion Mensch/i);
  results["ggl-markup"] = {
    status: ggl.status,
    bytes: html.length,
    pagination: [...html.matchAll(/page[=\"]{1,2}(\d+)/gi)].slice(0, 12).map((match) => match[0]),
    sample: html.slice(Math.max(0, index - 500), index + 3500).replace(/\s+/g, " ")
  };
  const page2 = await fetch("https://www.gluecksspiel-behoerde.de/de/fuer-spielende/uebersicht-erlaubter-anbieter-whitelist?tx_solr%5Bpage%5D=2", {
    headers: { "User-Agent": BROWSER_UA, Accept: "text/html" }
  });
  const html2 = await page2.text();
  results["ggl-page2"] = {
    status: page2.status,
    bytes: html2.length,
    firstProvider: html2.match(/h3[^>]*>([\s\S]{2,120}?)<\/h3>/)?.[1]?.replace(/<[^>]+>/g, " ").trim(),
    sameAsPage1: html === html2
  };
} catch (error) {
  results["ggl-markup"] = { error: String(error).slice(0, 200) };
}

await mkdir("public/data", { recursive: true });
await writeFile("public/data/regulator-probe.json", JSON.stringify(results, null, 2));
console.log(JSON.stringify(Object.fromEntries(Object.entries(results).map(([url, result]) => [url, { status: result.status, type: result.type, bytes: result.bytes, markers: result.markers, error: result.error }])), null, 2));
