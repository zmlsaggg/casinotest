import { fetchText } from "../lib/http.mjs";
import { stripTags } from "../lib/html.mjs";

const SOURCE = "https://www.gluecksspiel-behoerde.de/de/fuer-spielende/uebersicht-erlaubter-anbieter-whitelist";
const MAX_PAGES = 30;

const ACTIVITY_MAP = [
  { pattern: /Virtuelle Automatenspiele/i, activity: "Virtuelle Automatenspiele (virtual slots)" },
  { pattern: /Online-Poker/i, activity: "Online poker" },
  { pattern: /Sportwetten/i, activity: "Sports betting" },
  { pattern: /Online-Casinospiele/i, activity: "Online casino games" },
  { pattern: /Pferdewetten/i, activity: "Horse betting" },
  { pattern: /Online/i, activity: "Online gambling" }
];

const DOMAIN_PATTERN = /^[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+\.[a-z]{2,}$/i;

function parsePage(html) {
  const text = stripTags(html);
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const providers = [];
  let current = undefined;
  const flush = () => {
    if (current?.name && (current.domains.length || current.activities.length)) providers.push(current);
    current = undefined;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^[A-ZÄÖÜ]/.test(line) && line.length >= 2 && line.length <= 90 && /GmbH|A\/S|A\.S\.|Limited|Ltd|B\.V\.|N\.V\.|e\.V\.|AB|plc|PLC|S\.p\.A|LLC|Inc/.test(line) === false && false) continue;
    const isHeading = /^(Sportwetten|Virtuelle Automatenspiele|Online-Poker|Pferdewetten im Internet|Gewerbliche Spielvermittlung|Soziallotterien|Staatliche Klassenlotterien|Lotterieeinnehmer der GKL|Staatliche Lotterien des DLTB|Casinospiele in Spielbanken|Online-Casinospiele|Sparlotterien)$/i.test(line);
    if (isHeading) {
      if (!current) current = { name: "", activities: [], domains: [], address: undefined, authority: undefined, firstLicence: undefined };
      if (!current.activities.includes(line)) current.activities.push(line);
      continue;
    }
    if (line === "Internetseite(n)" || line.startsWith("Adresse:")) {
      if (!current) current = { name: "", activities: [], domains: [], address: undefined, authority: undefined, firstLicence: undefined };
      continue;
    }
    if (/^Erstmaliges Erlaubnisdatum:/i.test(line) || /^Folgeerlaubnisdatum:/i.test(line)) {
      if (current) current.firstLicence = line.split(":")[1]?.trim();
      continue;
    }
    if (DOMAIN_PATTERN.test(line) && !line.includes("gluecksspiel-behoerde")) {
      if (!current) current = { name: "", activities: [], domains: [], address: undefined, authority: undefined, firstLicence: undefined };
      current.domains.push(line.toLowerCase());
      continue;
    }
    if (/^Zuständigkeit:/i.test(line) && current) { current.authority = line.split(":")[1]?.trim(); continue; }
    if (current && !current.name && line.length >= 2 && line.length <= 110 && !/^(Adresse|Vertriebsgebiet|Standorte|Vertriebsweg):/.test(line)) {
      current.name = line;
      continue;
    }
    if (current && current.name && line.length <= 160 && !current.address && !/^(ld\.|Nr\.)/.test(line)) {
      current.address = line;
    }
  }
  flush();
  return providers;
}

export async function syncGgl() {
  const pages = [];
  let lastUpdated;
  for (let page = 0; page < MAX_PAGES; page++) {
    const url = page === 0 ? SOURCE : `${SOURCE}?tx_solr%5Bpage%5D=${page + 1}`;
    const html = await fetchText(url, { timeout: 45_000 });
    lastUpdated ??= html.match(/Zuletzt aktualisiert am:\s*([0-9.]{8,10})/i)?.[1];
    const found = parsePage(html);
    if (!found.length) break;
    pages.push(found);
    if (!/page\s*=\s*\d+|tx_solr/i.test(html) && page > 0) break;
  }
  const seen = new Set();
  const records = [];
  for (const provider of pages.flat()) {
    if (!provider.name || !provider.domains.length) continue;
    const key = `${provider.name}|${provider.domains.join(",")}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const online = provider.activities.some((activity) => /Virtuelle Automatenspiele|Online-Poker|Online-Casinospiele|Sportwetten/i.test(activity));
    if (!online) continue;
    const domainCounts = new Map();
    for (const domain of provider.domains) {
      domainCounts.set(domain, (domainCounts.get(domain) ?? 0) + 1);
      records.push({
        id: `GGL:${provider.name}:${domain}${(domainCounts.get(domain) ?? 1) > 1 ? `#${domainCounts.get(domain)}` : ""}`,
        regulator: "GGL",
        regulatorName: "Gemeinsame Glücksspielbehörde der Länder",
        jurisdiction: "DE",
        licensee: provider.name,
        licenceNumber: "",
        licenceType: "German federal whitelist",
        activities: provider.activities,
        status: "active",
        statusDetail: provider.authority ? `Competent authority: ${provider.authority}` : undefined,
        issued: undefined,
        expires: undefined,
        domains: [domain],
        sourceUrl: SOURCE,
        checkedAt: new Date().toISOString().slice(0, 10)
      });
    }
  }
  if (!records.length) throw new Error("GGL whitelist produced zero records");
  return {
    records,
    info: {
      code: "GGL",
      name: "Gemeinsame Glücksspielbehörde der Länder",
      jurisdiction: "DE",
      coverage: "Official German whitelist of licensed gambling providers with their approved .de domains. Last updated by the regulator: " + (lastUpdated ?? "unknown") + ".",
      sourceUrl: SOURCE,
      licenceCount: records.length,
      status: "synced"
    }
  };
}
