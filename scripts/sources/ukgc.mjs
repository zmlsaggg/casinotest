import { fetchText } from "../lib/http.mjs";
import { parseCsv, pick } from "../lib/csv.mjs";

const DOWNLOAD = "https://www.gamblingcommission.gov.uk/downloads/";
const REGISTER = "https://www.gamblingcommission.gov.uk/public-register/businesses";
const FILES = {
  businesses: "business-licence-register-businesses.csv",
  trading: "business-licence-register-trading-names.csv",
  domains: "business-licence-register-domain-names.csv",
  licences: "business-licence-register-licences.csv"
};

const statusOf = (raw) => {
  const value = String(raw).toLowerCase();
  if (value === "active") return "active";
  if (value.includes("suspend")) return "adverse";
  if (value.includes("revok") || value.includes("cancel")) return "adverse";
  return "unknown";
};

export async function syncUkgc() {
  const [businesses, trading, domains, licences] = await Promise.all(
    Object.entries(FILES).map(async ([kind, filename]) => {
      const body = await fetchText(DOWNLOAD + filename, { accept: "text/csv" });
      if (body.length < 200 || body.trimStart().startsWith("<")) throw new Error(`UKGC ${kind} download was not a CSV`);
      return parseCsv(body);
    })
  );
  const debug = {
    headers: {
      businesses: Object.keys(businesses[0] ?? {}),
      trading: Object.keys(trading[0] ?? {}),
      domains: Object.keys(domains[0] ?? {}),
      licences: Object.keys(licences[0] ?? {})
    },
    rows: { businesses: businesses.length, trading: trading.length, domains: domains.length, licences: licences.length }
  };
  const names = new Map();
  for (const row of businesses) {
    const id = pick(row, "Account Number", "Account No", "Account ID");
    const name = pick(row, "Licence Account Name", "Account Name", "Business Name", "Name");
    if (id && name) names.set(id, name);
  }
  const tradingNames = new Map();
  for (const row of trading) {
    const id = pick(row, "Account Number");
    const name = pick(row, "Trading Name", "Trading Name / Brand", "Name");
    const status = pick(row, "Trading Name Status", "Status").toLowerCase();
    if (!id || !name || (status && status !== "active")) continue;
    tradingNames.set(id, [...(tradingNames.get(id) ?? []), name]);
  }
  const domainNames = new Map();
  for (const row of domains) {
    const id = pick(row, "Account Number");
    const host = pick(row, "Domain Name", "Website Domain", "Domain").replace(/^https?:\/\//i, "").split(/[/?#]/)[0].toLowerCase().replace(/^www\./, "");
    const status = pick(row, "Domain Name Status", "Domain Status", "Status").toLowerCase();
    if (!id || !host || (status && !["active", "white label"].includes(status))) continue;
    domainNames.set(id, [...new Set([...(domainNames.get(id) ?? []), host])]);
  }
  const records = [];
  const seen = new Map();
  for (const row of licences) {
    const id = pick(row, "Account Number");
    const licensee = names.get(id) ?? pick(row, "Licence Account Name", "Account Name");
    const licenceNumber = pick(row, "Licence Number", "License Number", "Licence No");
    if (!id || !licensee || !licenceNumber) continue;
    const activity = pick(row, "Activity", "Product", "Licensed Activity");
    const type = pick(row, "Licence Type", "License Type", "Type");
    const baseId = `UKGC:${licenceNumber}:${type}:${activity}`;
    const occurrence = (seen.get(baseId) ?? 0) + 1;
    seen.set(baseId, occurrence);
    records.push({
      id: `${baseId}#${occurrence}`,
      regulator: "UKGC",
      regulatorName: "UK Gambling Commission",
      jurisdiction: "GB",
      licensee,
      tradingNames: tradingNames.get(id) ?? [],
      licenceNumber,
      licenceType: type || undefined,
      activities: [type, activity].filter(Boolean),
      status: statusOf(pick(row, "Licence Status", "License Status", "Status")),
      domains: domainNames.get(id) ?? [],
      sourceUrl: REGISTER,
      checkedAt: new Date().toISOString().slice(0, 10)
    });
  }
  debug.withDomains = records.filter((record) => record.domains.length).length;
  debug.withTradingNames = records.filter((record) => record.tradingNames.length).length;
  if (!records.length) {
    const error = new Error("UKGC produced zero licence records");
    error.debug = debug;
    throw error;
  }
  return {
    records,
    debug,
    info: {
      code: "UKGC",
      name: "UK Gambling Commission",
      jurisdiction: "GB",
      coverage: "Great Britain business licence register: licensees, licence numbers, activities and approved domains.",
      sourceUrl: REGISTER,
      licenceCount: records.length,
      status: "synced"
    }
  };
}
