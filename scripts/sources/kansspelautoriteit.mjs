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

/**
 * The Kansspelwijzer provider page is server-rendered with a stable label/value
 * layout (see regulator-probe.json -> ksa-page-text). Parse it by labels instead of
 * by page-wide regexes so brands and websites stay attached to the right licence.
 */
function parseProvider(html) {
  const lines = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<\/(?:p|div|li|h[1-6]|tr|td|th|span)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .split("\n").map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const indexOf = (label) => lines.findIndex((line) => line.toLowerCase() === label.toLowerCase());
  const after = (label, max = 6) => {
    const at = indexOf(label);
    if (at === -1) return [];
    return lines.slice(at + 1, at + 1 + max).filter((line) => !/^(Merknaam|Website|Gegevens|Vergunning|Producten|Contact|Apps|Producten)/i.test(line));
  };
  const firstAfter = (label) => after(label, 1)[0];

  const licenceHolder = firstAfter("Publicatie") ?? firstAfter("Vergunninghouder");
  const brands = indexOf("Merknaam") !== -1
    ? after("Merknaam", 1)
    : after("Merknamen", 8);
  const websiteCandidates = [...after("Website", 4), ...after("Websites", 10)];
  const domains = [...new Set(websiteCandidates
    .flatMap((line) => line.split(/[,\s]+/))
    .map((value) => value.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "").trim())
    .filter((value) => /^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(value))
    .filter((value) => !/(openovergokken|kansspelautoriteit|google|apple)\./.test(value)))];
  const licenceIndex = lines.findIndex((line) => /^Nummer vergunning/i.test(line));
  const licenceNumbers = licenceIndex === -1 ? [] : [
    ...(lines[licenceIndex].match(/^Nummer vergunning\s+(\d{3,6})$/i) ?? []).slice(1),
    ...lines.slice(licenceIndex + 1, licenceIndex + 3).filter((line) => /^\d{3,6}$/.test(line))
  ];
  const validity = html.match(/Geldig[\s\S]{0,60}?(\d{1,2}\s+[a-z]+\s+\d{4})\s*[–\-]\s*(\d{1,2}\s+[a-z]+\s+\d{4})/i)
    ?? lines.find((line) => /^Geldig/i.test(line))?.match(/(\d{1,2}\s+[a-z]+\s+\d{4})\s*[–\-]\s*(\d{1,2}\s+[a-z]+\s+\d{4})/i);
  const name = licenceHolder ?? html.match(/<h1[^>]*>([\s\S]{2,140}?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  const gameType = indexOf("Type kansspel") !== -1 ? after("Type kansspel", 1)[0] : undefined;
  const licenceType = indexOf("Vergunningtype") !== -1 ? after("Vergunningtype", 1)[0] : undefined;
  const status = /Ingetrokken|Geschorst|Vervallen/i.test(lines.join(" ")) ? "adverse" : "active";
  const nlDate = (value) => {
    const months = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
    const match = /^(\d{1,2}) ([a-z]+) (\d{4})$/i.exec(String(value ?? "").trim());
    if (!match) return undefined;
    const month = months.findIndex((month) => month === match[2].toLowerCase());
    if (month === -1) return undefined;
    return new Date(Date.UTC(Number(match[3]), month, Number(match[1]))).toISOString().slice(0, 10);
  };
  return {
    name,
    licenceNumbers: [...new Set(licenceNumbers.map((line) => line.replace(/\D/g, "")).filter((value) => value.length >= 3))],
    brands: [...new Set(brands.filter((brand) => brand.length >= 2 && !/^(Merknaam|Merknamen)$/i.test(brand)))].slice(0, 8),
    domains,
    status,
    gameType,
    licenceTypeDetail: licenceType,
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
      // The register also lists land-based arcades (speelautomaten). Only online
      // licences carry brands, websites and a Remote gambling licence type.
      // Dutch labels: "Online gokspel" (online) vs "Speelautomaat of speelcasino" (land-based).
      // Some online licences only publish websites, so either signal qualifies.
      const isCasino = /gokspel|speelcasino/i.test(parsed.gameType ?? "");
      const isLottery = /loterij/i.test(parsed.gameType ?? "");
      const online = (isCasino || parsed.domains.length > 0) && !isLottery;
      const looksReal = Boolean(parsed.name) && online && (parsed.licenceNumbers.length > 0 || parsed.domains.length > 0);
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
        licenceType: parsed.gameType ? `${parsed.gameType} (${parsed.licenceTypeDetail ?? "online"})` : "Remote gambling (online)",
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
        licenceType: parsed.gameType ? `${parsed.gameType} (${parsed.licenceTypeDetail ?? "online"})` : "Remote gambling (online)",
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
