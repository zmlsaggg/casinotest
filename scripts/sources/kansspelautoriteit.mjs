import { fetchText, mapSeries } from "../lib/http.mjs";
import { anchors, parseHtml } from "../lib/html.mjs";
import { mkdir, writeFile } from "node:fs/promises";

const saveDebug = async (name, content) => {
  await mkdir(".sync-debug", { recursive: true });
  await writeFile(`.sync-debug/${name}`, content).catch(() => {});
};

const SOURCE = "https://openovergokken.nl/kansspelwijzer";
const DETAIL = "https://openovergokken.nl/kansspelwijzer";
/**
 * The public register renders provider pages server-side but lazy-loads its
 * index through AJAX, so provider pages are enumerated by their numeric id.
 * Ids are contiguous per language and the scan stops after a run of misses.
 */
const MAX_ID = Number(process.env.KSA_MAX_ID ?? 700);
const MISS_LIMIT = 60;

const DOMAIN_PATTERN = /\b(?:[a-z0-9][a-z0-9-]*\.)+(?:nl|com|eu|de|be|io|co|net|org)\b/gi;

function parseProvider(html) {
  const text = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&amp;/g, "&").replace(/&nbsp;/g, " ")
    .split("\n").map((line) => line.trim()).filter(Boolean).join("\n");
  const licenceNumbers = [...new Set([
    ...[...text.matchAll(/\b\d{4}\/\d{2}\.\d{3}\.\d{3}\b/g)].map((match) => match[0]),
    ...[...text.matchAll(/Nummer vergunning\s*\n?\s*(\d{3,6})/gi)].map((match) => match[1])
  ])];
  const validity = text.match(/Geldig\s*\n?\s*(\d{1,2} [a-z]+ \d{4})\s*[–-]\s*(\d{1,2} [a-z]+ \d{4})/i);
  const brands = [...new Set([...text.matchAll(/Merken?\s*\n([^\n]{1,80})/g)].flatMap((match) => match[1].split(/[,;]/).map((brand) => brand.trim()).filter(Boolean)))];
  const sections = text.split(/\n(?=Website[s]?\s*\n)/i);
  const sitesBlock = sections.find((section) => /^Website[s]?\s*\n/i.test(section))?.split(/\n(?=Gegevens|Vergunning|Producten|Contact)/i)[0] ?? "";
  const domains = [...new Set([...sitesBlock.matchAll(DOMAIN_PATTERN)].map((match) => match[0].toLowerCase()))];
  const name = html.match(/<h1[^>]*>([\s\S]{2,140}?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  const status = /Ingetrokken|Geschorst|Vervallen/i.test(text) ? "adverse" : "active";
  const nlDate = (value) => {
    const months = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
    const match = /^(\d{1,2}) ([a-z]+) (\d{4})$/i.exec(String(value ?? "").trim());
    if (!match) return undefined;
    const month = months.findIndex((name) => name === match[2].toLowerCase());
    if (month === -1) return undefined;
    return new Date(Date.UTC(Number(match[3]), month, Number(match[1]))).toISOString().slice(0, 10);
  };
  return {
    name,
    licenceNumbers,
    brands,
    domains,
    status,
    issued: nlDate(validity?.[1]),
    expires: nlDate(validity?.[2])
  };
}

export async function syncKansspelautoriteit() {
  const debug = { scanned: 0, hits: 0 };
  const records = [];
  const seenLicences = new Set();
  let misses = 0;
  let id = 1;
  const missed = [];
  while (id <= MAX_ID && misses < MISS_LIMIT) {
    const url = `${DETAIL}/${id}`;
    let html = "";
    try {
      html = await fetchText(url, { timeout: 20_000, retries: 0, browser: true });
    } catch {
      misses++;
      id++;
      continue;
    }
    const parsed = parseProvider(html);
    const looksReal = parsed.name && (parsed.licenceNumbers.length || parsed.domains.length);
    if (!looksReal) {
      misses++;
      if (missed.length < 8) missed.push({ id, name: parsed.name ?? null, bytes: html.length });
      id++;
      continue;
    }
    misses = 0;
    debug.hits++;
    const licenceKey = parsed.licenceNumbers[0] ?? `id-${id}`;
    if (seenLicences.has(licenceKey)) { id++; debug.scanned++; continue; }
    seenLicences.add(licenceKey);
    for (const domain of parsed.domains) {
      records.push({
        id: `KSA:${licenceKey}:${domain}`,
        regulator: "KSA",
        regulatorName: "Kansspelautoriteit (Netherlands Gambling Authority)",
        jurisdiction: "NL",
        licensee: parsed.name,
        tradingNames: parsed.brands,
        licenceNumber: licenceKey,
        licenceType: "Remote gambling (online)",
        activities: [],
        status: parsed.status,
        statusDetail: `Kansspelwijzer entry ${id}`,
        issued: parsed.issued,
        expires: parsed.expires,
        domains: [domain],
        sourceUrl: url,
        checkedAt: new Date().toISOString().slice(0, 10)
      });
    }
    if (!parsed.domains.length && parsed.licenceNumbers.length) {
      records.push({
        id: `KSA:${licenceKey}`,
        regulator: "KSA",
        regulatorName: "Kansspelautoriteit (Netherlands Gambling Authority)",
        jurisdiction: "NL",
        licensee: parsed.name,
        tradingNames: parsed.brands,
        licenceNumber: licenceKey,
        licenceType: "Remote gambling (online)",
        activities: [],
        status: parsed.status,
        statusDetail: `Kansspelwijzer entry ${id}`,
        issued: parsed.issued,
        expires: parsed.expires,
        domains: [],
        sourceUrl: url,
        checkedAt: new Date().toISOString().slice(0, 10)
      });
    }
    debug.scanned++;
    id++;
  }
  debug.idsScanned = id;
  debug.missed = missed;
  if (!records.length) {
    const error = new Error(`Kansspelwijzer produced zero records (${JSON.stringify(debug).slice(0, 300)})`);
    error.debug = debug;
    throw error;
  }
  return {
    records,
    info: {
      code: "KSA",
      name: "Kansspelautoriteit",
      jurisdiction: "NL",
      coverage: "Official Dutch licence register (Kansspelwijzer). Each online-casino licensee is listed with its licence numbers, brands and approved websites.",
      sourceUrl: SOURCE,
      licenceCount: records.length,
      status: "synced"
    },
    debug
  };
}
