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

// Kansspelwijzer hydration discovery
try {
  const page = await fetch("https://openovergokken.nl/kansspelwijzer/", { headers: { "User-Agent": BROWSER_UA, Accept: "text/html" } });
  const html = await page.text();
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((match) => match[1]);
  const inline = [...html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1]).join("\n");
  const dataAttrs = [...html.matchAll(/data-[a-z-]+="([^"]{1,200})"/g)].map((match) => match[1]).slice(0, 40);
  const candidates = ["https://openovergokken.nl/kansspelwijzer/2", "https://openovergokken.nl/kansspelwijzer?page=2", "https://openovergokken.nl/kansspelwijzer.json"];
  const probeResults = {};
  for (const url of candidates) {
    try {
      const response = await fetch(url, { headers: { "User-Agent": BROWSER_UA, Accept: "*/*" } });
      const text = await response.text();
      probeResults[url] = { status: response.status, type: response.headers.get("content-type"), bytes: text.length, firstProvider: text.match(/kansspelwijzer\/(\d+)/)?.[1], hasBetmgm: /BetMGM/i.test(text) };
    } catch (error) { probeResults[url] = { error: String(error).slice(0, 120) }; }
  }
  results["ksa-hydration"] = {
    status: page.status,
    bytes: html.length,
    scripts: scripts.slice(0, 12),
    inlineMentions: {
      kansspelwijzerApi: /kansspelwijzer[^"'\s]{0,40}api|api[^"'\s]{0,40}kansspelwijzer/i.test(inline),
      fetchCalls: [...inline.matchAll(/fetch\(([^)]{0,140})\)/g)].map((match) => match[1]).slice(0, 8),
      urlPatterns: [...new Set([...inline.matchAll(/["'](\/[a-z0-9/_.-]*(?:api|json|load|kansspel)[a-z0-9/_.-]*)["']/gi)].map((match) => match[1]))].slice(0, 12)
    },
    dataAttrs: dataAttrs.slice(0, 20),
    probeResults
  };
} catch (error) {
  results["ksa-hydration"] = { error: String(error).slice(0, 200) };
}

// Kansspelwijzer sitemap shape
try {
  const response = await fetch("https://openovergokken.nl/sitemap.xml", { headers: { "User-Agent": BROWSER_UA, Accept: "application/xml" } });
  const xml = await response.text();
  const locs = [...xml.matchAll(/<loc>([\s\S]*?)<\/loc>/g)].map((match) => match[1].trim());
  const kans = locs.filter((loc) => /kansspelwijzer/.test(loc));
  results["ksa-sitemap"] = {
    status: response.status,
    bytes: xml.length,
    locCount: locs.length,
    kansCount: kans.length,
    kansSample: kans.slice(0, 12),
    otherSample: locs.slice(0, 8),
    childSitemaps: locs.filter((loc) => /\.xml$/.test(loc)).slice(0, 10)
  };
  if (kans.length) {
    const detail = await fetch(kans[0], { headers: { "User-Agent": BROWSER_UA, Accept: "text/html" } });
    const html = await detail.text();
    const text = html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<style[\s\S]*?<\/style>/g, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
    const marker = text.search(/Nummer vergunning|Vergunninghouder|Handelsnaam/i);
    results["ksa-detail"] = { url: kans[0], status: detail.status, bytes: html.length, sample: text.slice(Math.max(0, marker - 200), marker + 1200) };
  }
} catch (error) {
  results["ksa-sitemap"] = { error: String(error).slice(0, 200) };
}

// Kansspelwijzer provider page text structure
try {
  const response = await fetch("https://openovergokken.nl/kansspelwijzer/21", { headers: { "User-Agent": BROWSER_UA, Accept: "text/html" } });
  const html = await response.text();
  const text = html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<style[\s\S]*?<\/style>/g, " ")
    .replace(/<\/(?:p|div|li|h[1-6]|tr|td|th)>/g, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
  results["ksa-page-text"] = {
    status: response.status,
    bytes: html.length,
    textSample: text.slice(0, 3000)
  };
} catch (error) {
  results["ksa-page-text"] = { error: String(error).slice(0, 200) };
}

// Which Kansspelwijzer entries lack brand/website blocks, and what they look like
try {
  const samples = [5, 8, 12, 21, 40];
  const out = {};
  for (const id of samples) {
    const response = await fetch(`https://openovergokken.nl/kansspelwijzer/${id}`, { headers: { "User-Agent": BROWSER_UA, Accept: "text/html" } });
    const html = await response.text();
    const text = html.replace(/<script[\s\S]*?<\/script>/g, " ").replace(/<style[\s\S]*?<\/style>/g, " ")
      .replace(/<\/(?:p|div|li|h[1-6]|tr|td|th|span)>/gi, "\n").replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ").split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
    const start = text.indexOf("Kruimelpad");
    out[id] = { status: response.status, slice: text.slice(start, start + 34).join(" | ") };
  }
  results["ksa-pages"] = out;
} catch (error) {
  results["ksa-pages"] = { error: String(error).slice(0, 200) };
}

// Full Kansspelwijzer id coverage: where do providers actually live?
try {
  const { poolMap } = await import("./lib/http.mjs");
  const ids = Array.from({ length: 900 }, (_, index) => index + 1);
  const scan = await poolMap(ids, async (id) => {
    try {
      const response = await fetch(`https://openovergokken.nl/kansspelwijzer/${id}`, { headers: { "User-Agent": BROWSER_UA }, signal: AbortSignal.timeout(12_000) });
      const html = await response.text();
      const notFound = /Pagina niet gevonden/i.test(html);
      const provider = /Kruimelpad[\s\S]{0,400}?Kansspelwijzer[\s\S]{0,200}?<\/a>[^<]*<[^>]*>\s*([^<]{2,80})/i.exec(html)?.[1]?.trim();
      const casino = /Type kansspel[\s\S]{0,300}?Online gokspel|Type kansspel[\s\S]{0,300}?Speelcasino/i.test(html);
      return { id, status: response.status, notFound, provider: provider ?? null, casino, bytes: html.length };
    } catch (error) {
      return { id, error: String(error).slice(0, 60) };
    }
  }, { concurrency: 10 });
  const ok = scan.filter((entry) => entry && !entry.error && !entry.notFound);
  results["ksa-coverage"] = {
    total: scan.length,
    notFound: scan.filter((entry) => entry && entry.notFound).length,
    errors: scan.filter((entry) => entry && entry.error).length,
    ok: ok.length,
    casino: ok.filter((entry) => entry.casino).length,
    range: [Math.min(...ok.map((entry) => entry.id)), Math.max(...ok.map((entry) => entry.id))],
    providers: ok.slice(0, 25).map((entry) => `${entry.id}:${entry.provider}`),
    providerCount: new Set(ok.map((entry) => entry.provider).filter(Boolean)).size
  };
} catch (error) {
  results["ksa-coverage"] = { error: String(error).slice(0, 200) };
}

await mkdir("public/data", { recursive: true });
await writeFile("public/data/regulator-probe.json", JSON.stringify(results, null, 2));
console.log(JSON.stringify(Object.fromEntries(Object.entries(results).map(([url, result]) => [url, { status: result.status, type: result.type, bytes: result.bytes, markers: result.markers, error: result.error }])), null, 2));
