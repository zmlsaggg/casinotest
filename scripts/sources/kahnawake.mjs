import { fetchText } from "../lib/http.mjs";
import { decodeEntities } from "../lib/html.mjs";

/**
 * Kahnawà:ke Gaming Commission (KGC), Canada.
 *
 * The Commission publishes its interactive-gaming permit holders as a plain
 * two-column table — licensee, approved URL — which makes it one of the most
 * directly usable registers for domain matching:
 *
 *   <table><tr><th>OPERATOR</th><th>URL</th></tr>
 *     <tr><td>3-102-939256 SRL</td><td><a href="https://b7casino.com">…</a></td></tr>
 *
 * A second table lists "Casino software provider" authorisations, which are B2B
 * and deliberately not imported: a provider authorisation says nothing about
 * whether the site accepting players is itself permitted.
 */
const SOURCE = "https://gamingcommission.ca/interactive-gaming/permit-holders/";

const normalizeDomain = (value) => String(value ?? "")
  .toLowerCase()
  .replace(/^https?:\/\//, "")
  .replace(/^www\./, "")
  .replace(/[/?#].*$/, "")
  .trim();

const isDomain = (value) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(value);

export function parseKahnawake(html) {
  const tables = [...html.matchAll(/<table\b[\s\S]*?<\/table>/gi)].map((match) => match[0]);
  const records = [];
  for (const table of tables) {
    const header = [...table.matchAll(/<th\b[^>]*>([\s\S]{0,120}?)<\/th>/gi)].map((match) => decodeEntities(match[1].replace(/<[^>]+>/g, " ")).trim().toLowerCase());
    // Only the operator table has a URL column; the provider table has one column.
    if (!header.some((cell) => /url|website|domain/.test(cell))) continue;
    const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].slice(1);
    for (const row of rows) {
      const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((match) => match[1]);
      if (cells.length < 2) continue;
      const licensee = decodeEntities(cells[0].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
      const domains = [...new Set(cells.slice(1).flatMap((cell) => decodeEntities(cell.replace(/<[^>]+>/g, " "))
        .split(/[\s,;]+/)
        .map(normalizeDomain)
        .filter((value) => isDomain(value))))];
      if (!licensee || !domains.length) continue;
      for (const domain of domains) {
        records.push({
          id: `KGC:${licensee}:${domain}`,
          regulator: "KGC",
          regulatorName: "Kahnawà:ke Gaming Commission",
          jurisdiction: "CA",
          licensee,
          licenceNumber: "",
          licenceType: "Interactive gaming permit (Kahnawà:ke)",
          activities: ["Online casino"],
          status: "active",
          domains: [domain],
          sourceUrl: SOURCE,
          checkedAt: new Date().toISOString().slice(0, 10)
        });
      }
    }
  }
  return records;
}

export async function syncKahnawake() {
  const html = await fetchText(SOURCE, { timeout: 60_000, browser: true });
  const records = parseKahnawake(html);
  if (records.length < 20) {
    const error = new Error(`Kahnawake register produced only ${records.length} domain rows`);
    error.debug = { bytes: html.length, records: records.length };
    throw error;
  }
  return {
    records,
    info: {
      code: "KGC",
      name: "Kahnawà:ke Gaming Commission",
      jurisdiction: "CA",
      coverage: "Official list of interactive-gaming permit holders published by the Kahnawà:ke Gaming Commission, with the approved URL for each operator. Software-provider authorisations are excluded because they are B2B.",
      sourceUrl: SOURCE,
      licenceCount: records.length,
      status: "synced"
    },
    debug: { records: records.length, bytes: html.length }
  };
}
