export interface UkgcCsvFile {
  name: string;
  text: string;
}

type Row = Record<string, string>;
const SOURCE_URL = "https://www.gamblingcommission.gov.uk/public-register/businesses";
const DOWNLOAD_URL = "https://www.gamblingcommission.gov.uk/public-register/businesses/download";

function normalizeHeader(value: string): string {
  return value.replace(/^\uFEFF/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function parseCsv(text: string): Row[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const input = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"' && input[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && field.length === 0) quoted = true;
    else if (char === ",") { row.push(field); field = ""; }
    else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((cell) => cell.trim())) rows.push(row);
      row = [];
    } else field += char;
  }
  row.push(field);
  if (row.some((cell) => cell.trim())) rows.push(row);
  if (rows.length < 2) throw new Error("CSV file has no data rows.");
  const headers = rows[0].map(normalizeHeader);
  return rows.slice(1).map((cells) => Object.fromEntries(headers.map((header, index) => [header, (cells[index] ?? "").trim()])));
}

function value(row: Row, ...aliases: string[]): string {
  for (const alias of aliases) {
    const found = row[normalizeHeader(alias)];
    if (found) return found;
  }
  return "";
}

function account(row: Row): string {
  return value(row, "Account Number", "Account No", "Account ID", "Account Reference");
}

function classify(rows: Row[]): "businesses" | "licences" | "domains" | "trading" | "unknown" {
  const headers = new Set(Object.keys(rows[0] ?? {}));
  if (headers.has("domainname") && headers.has("accountnumber")) return "domains";
  if (headers.has("tradingname") && headers.has("accountnumber")) return "trading";
  if (headers.has("licencenumber") && headers.has("accountnumber")) return "licences";
  if ((headers.has("accountname") || headers.has("businessname")) && headers.has("accountnumber")) return "businesses";
  return "unknown";
}

function normalizedStatus(raw: string): "active" | "suspended" | "revoked" | "unknown" {
  const status = raw.toLowerCase();
  if (status === "active") return "active";
  if (status.includes("suspend")) return "suspended";
  if (status.includes("revok")) return "revoked";
  return "unknown";
}

/**
 * Converts the four official UKGC business-register CSV exports in memory.
 * No source data is uploaded or persisted by this function.
 */
export function importUkgcBusinessRegister(files: UkgcCsvFile[], snapshotDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(snapshotDate) || !Number.isFinite(Date.parse(snapshotDate))) {
    throw new Error("Enter the register's own “Last updated” date as YYYY-MM-DD.");
  }
  const parsed = files.map((file) => ({ name: file.name, rows: parseCsv(file.text) }));
  const grouped = new Map<string, Row[]>();
  for (const file of parsed) {
    const kind = classify(file.rows);
    if (kind === "unknown") throw new Error(`Could not identify the UKGC CSV type for “${file.name}”. Select the four original register CSV files.`);
    if (grouped.has(kind)) throw new Error(`More than one ${kind} CSV was selected.`);
    grouped.set(kind, file.rows[0] ? file.rows : []);
  }
  for (const kind of ["businesses", "licences", "domains", "trading"] as const) {
    if (!grouped.has(kind)) throw new Error(`Missing the official UKGC ${kind} CSV export.`);
  }

  const businesses = new Map<string, string>();
  for (const row of grouped.get("businesses")!) {
    const id = account(row);
    const name = value(row, "Licence Account Name", "Account Name", "Business Name", "Name");
    if (id && name) businesses.set(id, name);
  }
  const domains = new Map<string, string[]>();
  for (const row of grouped.get("domains")!) {
    const id = account(row);
    const host = value(row, "Domain Name", "Website Domain", "Domain");
    const status = value(row, "Domain Name Status", "Domain Status", "Status").toLowerCase();
    if (id && host && (!status || status === "active" || status === "white label")) {
      const current = domains.get(id) ?? [];
      current.push(host.replace(/^https?:\/\//i, "").replace(/\/$/, "").toLowerCase());
      domains.set(id, current);
    }
  }
  const trading = new Map<string, string[]>();
  for (const row of grouped.get("trading")!) {
    const id = account(row);
    const name = value(row, "Trading Name", "Trading Name / Brand", "Name");
    const status = value(row, "Trading Name Status", "Status").toLowerCase();
    if (id && name && (!status || status === "active")) {
      const current = trading.get(id) ?? [];
      current.push(name);
      trading.set(id, current);
    }
  }

  const operators = grouped.get("licences")!.flatMap((row) => {
    const id = account(row);
    const name = businesses.get(id) ?? value(row, "Licence Account Name", "Account Name", "Business Name");
    const licenseNumber = value(row, "Licence Number", "License Number", "Licence No");
    if (!id || !name || !licenseNumber) return [];
    const activity = value(row, "Activity", "Product", "Licensed Activity");
    const type = value(row, "Licence Type", "License Type", "Type");
    const scope = [type, activity].filter(Boolean).join(" ");
    return [{
      name,
      tradingNames: trading.get(id) ?? [],
      domains: domains.get(id) ?? [],
      licenseNumber,
      regulator: "UK Gambling Commission",
      status: normalizedStatus(value(row, "Licence Status", "License Status", "Status")),
      sourceUrl: SOURCE_URL,
      jurisdiction: "Great Britain",
      permittedActivities: scope ? [scope] : [],
      checkedAt: snapshotDate
    }];
  });
  if (!operators.length) throw new Error("No usable licence rows were found. Check that the selected files are the current UKGC business-register exports.");
  return {
    updatedAt: snapshotDate,
    operators,
    games: [],
    deniedUrls: [],
    source: { name: "UK Gambling Commission — Register of gambling businesses", registerUrl: SOURCE_URL, downloadUrl: DOWNLOAD_URL, coverage: "Great Britain business licence register only; not a worldwide casino directory." }
  };
}
