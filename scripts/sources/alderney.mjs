import { fetchText } from "../lib/http.mjs";

/**
 * Alderney Gambling Control Commission (AGCC), Alderney.
 *
 * The Commission publishes its eGambling licensees as one text block per
 * company: the company name with its licence category in brackets, then the
 * word "Website" followed by every domain the licence covers:
 *
 *   Baytree (Alderney) Limited (1) Website www.platinumplaycasino.com www.royalvegascasino.com …
 *
 * Category 1 and 2 licences authorise player-facing eGambling; the page also
 * lists associates and hosting certificates, which are B2B and therefore not
 * imported. Entries whose website cell is "N/A" keep the company record but
 * contribute no domain, so they cannot produce a domain match by accident.
 */
const SOURCE = "https://www.gamblingcontrol.org/applications-guidance/egambling-licensees";

const clean = (value) => value
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ")
  .replace(/&amp;/g, "&")
  .replace(/\s+/g, " ")
  .trim();

const normalizeDomain = (value) => String(value ?? "")
  .toLowerCase()
  .replace(/^https?:\/\//, "")
  .replace(/^www\./, "")
  .replace(/[/?#].*$/, "")
  .trim();

const isDomain = (value) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(value);

export function parseAlderney(html) {
  const rows = [...html.matchAll(/<div role="listitem"[\s\S]{0,12000}?(?=<div role="listitem"|<\/main>)/gi)].map((match) => match[0]);
  const records = [];
  for (const row of rows) {
    const text = clean(row);
    const match = text.match(/Company Name \(Licence Category\)\s*(.+?)\s*\(([1-4](?:&[1-4])?)\)\s*Website\s*(.*)$/i);
    if (!match) continue;
    const licensee = match[1].trim();
    const category = match[2];
    const websiteCell = match[3].trim();
    const domains = [...new Set(websiteCell
      .split(/[\s,;]+/)
      .map(normalizeDomain)
      .filter((value) => isDomain(value) && !/gamblingcontrol\.org$/.test(value)))];
    const record = {
      id: `AGCC:${licensee}`,
      regulator: "AGCC",
      regulatorName: "Alderney Gambling Control Commission",
      jurisdiction: "GG",
      licensee,
      licenceNumber: "",
      licenceType: `eGambling licence category ${category}`,
      activities: ["Online casino"],
      status: "active",
      domains,
      sourceUrl: SOURCE,
      checkedAt: new Date().toISOString().slice(0, 10)
    };
    if (domains.length) {
      // One record per approved domain keeps register lookups exact.
      for (const domain of domains) records.push({ ...record, id: `AGCC:${licensee}:${domain}`, domains: [domain] });
    } else {
      // Company-level row only: no domain, so it documents the licensee without
      // creating a false domain match.
      records.push(record);
    }
  }
  return records;
}

export async function syncAlderney() {
  const html = await fetchText(SOURCE, { timeout: 60_000, browser: true });
  const records = parseAlderney(html);
  const withDomain = records.filter((record) => record.domains.length).length;
  if (withDomain < 5) {
    const error = new Error(`Alderney register produced only ${withDomain} domain rows`);
    error.debug = { bytes: html.length, records: records.length, withDomain };
    throw error;
  }
  return {
    records,
    info: {
      code: "AGCC",
      name: "Alderney Gambling Control Commission",
      jurisdiction: "GG",
      coverage: "Official eGambling licensee directory published by the Alderney Gambling Control Commission: each licensee with its licence category and the websites the licence covers. B2B associates and hosting certificates are not imported.",
      sourceUrl: SOURCE,
      licenceCount: records.length,
      status: "synced"
    },
    debug: { records: records.length, withDomain, bytes: html.length }
  };
}
