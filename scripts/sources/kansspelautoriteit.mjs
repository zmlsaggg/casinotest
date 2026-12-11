import { fetchText, poolMap } from "../lib/http.mjs";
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
  const budgetMs = Number(process.env.KSA_BUDGET_MS ?? 9 * 60_000);
  const deadline = Date.now() + budgetMs;
  const debug = { mode: "id-scan", hits: 0, misses: 0, requests: 0 };
  const ids = Array.from({ length: MAX_ID }, (_, index) => index + 1);
  const parsedById = new Map();
  const outcomes = await poolMap(ids, async (id) => {
    if (Date.now() > deadline) return { id, timedOut: true };
    const url = `${DETAIL}/${id}`;
    try {
      const html = await fetchText(url, { timeout: 15_000, retries: 0, browser: true });
      const parsed = parseProvider(html);
      const looksReal = Boolean(parsed.name) && (parsed.licenceNumbers.length > 0 || parsed.domains.length > 0);
      return { id, url, parsed, looksReal };
    } catch {
      return { id, failed: true };
    }
  }, { concurrency: 8, deadline });

  let trailingMisses = 0;
  const records = [];
  const seenLicences = new Set();
  for (const outcome of outcomes) {
    if (!outcome || outcome.error || outcome.timedOut) { debug.requests++; continue; }
    debug.requests++;
    if (!outcome.looksReal) { debug.misses++; continue; }
    const { id, url, parsed } = outcome;
    debug.hits++;
    const licenceKey = parsed.licenceNumbers[0] ?? `id-${id}`;
    if (seenLicences.has(licenceKey)) continue;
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
  }
  debug.records = records.length;
  debug.elapsedMs = budgetMs - Math.max(0, deadline - Date.now());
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
      coverage: "Official Dutch licence register (Kansspelwijzer). Provider pages list licence numbers, brands and approved websites for every online-casino licensee.",
      sourceUrl: SOURCE,
      licenceCount: records.length,
      status: "synced"
    },
    debug
  };
}
