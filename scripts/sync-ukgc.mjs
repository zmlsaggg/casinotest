import { mkdir, writeFile } from "node:fs/promises";

const base = "https://www.gamblingcommission.gov.uk/downloads/";
const sourcePage = "https://www.gamblingcommission.gov.uk/public-register/businesses";
const files = {
  businesses: "business-licence-register-businesses.csv",
  trading: "business-licence-register-trading-names.csv",
  domains: "business-licence-register-domain-names.csv",
  licences: "business-licence-register-licences.csv"
};

function parseCsv(input) {
  const rows = [];
  let row = [], field = "", quoted = false;
  const text = input.replace(/^\uFEFF/, "");
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field.length === 0) quoted = true;
    else if (ch === ",") { row.push(field.trim()); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field.trim()); field = "";
      if (row.some(Boolean)) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field.trim());
  if (row.some(Boolean)) rows.push(row);
  if (rows.length < 2) throw new Error("Downloaded UKGC CSV contains no data rows.");
  const headers = rows[0].map(normalize);
  return rows.slice(1).map(cells => Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? ""])));
}
function normalize(s) { return s.replace(/^\uFEFF/, "").toLowerCase().replace(/[^a-z0-9]/g, ""); }
function get(row, ...names) { for (const name of names) { const value = row[normalize(name)]; if (value) return value; } return ""; }
function account(row) { return get(row, "Account Number", "Account No", "Account ID", "Account Reference"); }
function statusOf(raw) {
  const s = raw.toLowerCase();
  if (s === "active") return "active";
  if (s.includes("suspend")) return "suspended";
  if (s.includes("revok") || s.includes("cancel")) return "revoked";
  return "unknown";
}
async function download(kind, filename) {
  const response = await fetch(base + filename, { headers: { "User-Agent": "SlotVerifier-OpenDataSync/1.0", Accept: "text/csv" } });
  if (!response.ok) throw new Error(`UKGC ${kind} download failed: HTTP ${response.status}`);
  const body = await response.text();
  if (body.length < 100 || body.trimStart().startsWith("<")) throw new Error(`UKGC ${kind} response was not a CSV file.`);
  return parseCsv(body);
}

const [businessRows, tradingRows, domainRows, licenceRows] = await Promise.all(
  Object.entries(files).map(([kind, filename]) => download(kind, filename))
);
const businesses = new Map();
for (const row of businessRows) {
  const id = account(row), name = get(row, "Licence Account Name", "Account Name", "Business Name", "Name");
  if (id && name) businesses.set(id, name);
}
const trading = new Map(), domains = new Map();
for (const row of tradingRows) {
  const id = account(row), name = get(row, "Trading Name", "Trading Name / Brand", "Name");
  const status = get(row, "Trading Name Status", "Status").toLowerCase();
  if (id && name && (!status || status === "active")) {
    const values = trading.get(id) ?? [];
    values.push(name); trading.set(id, values);
  }
}
for (const row of domainRows) {
  const id = account(row), raw = get(row, "Domain Name", "Website Domain", "Domain");
  const state = get(row, "Domain Name Status", "Domain Status", "Status").toLowerCase();
  if (!id || !raw || (state && state !== "active" && state !== "white label")) continue;
  let host = raw.replace(/^https?:\/\//i, "").split(/[/?#]/)[0].toLowerCase().replace(/^www\./, "");
  if (!host) continue;
  const values = domains.get(id) ?? [];
  values.push(host); domains.set(id, values);
}
const operators = licenceRows.flatMap(row => {
  const id = account(row), name = businesses.get(id) ?? get(row, "Licence Account Name", "Account Name", "Business Name");
  const licenseNumber = get(row, "Licence Number", "License Number", "Licence No");
  if (!id || !name || !licenseNumber) return [];
  const activity = get(row, "Activity", "Product", "Licensed Activity");
  const type = get(row, "Licence Type", "License Type", "Type");
  const scope = [type, activity].filter(Boolean).join(" ");
  return [{
    name, tradingNames: trading.get(id) ?? [], domains: [...new Set(domains.get(id) ?? [])],
    licenseNumber, regulator: "UK Gambling Commission",
    status: statusOf(get(row, "Licence Status", "License Status", "Status")),
    sourceUrl: sourcePage, jurisdiction: "Great Britain",
    permittedActivities: scope ? [scope] : []
  }];
});
if (!operators.length) throw new Error("UKGC download completed but produced zero usable licence records.");

// Curated exact-domain record from the Curaçao Gaming Authority's own pages.
// The domain verifier lists stake.com as approved for this licence, while the
// register currently says "Assessment in progress" and the certificate portal
// says "Active". Keep status unknown until the regulator resolves that conflict.
operators.push({
  name: "Medium Rare N.V.",
  tradingNames: ["Stake"],
  domains: ["stake.com"],
  licenseNumber: "OGL/2024/1451/0918",
  regulator: "Curaçao Gaming Authority",
  status: "unknown",
  statusDetail: "The CGA domain-verification page lists stake.com as an approved domain under this licence, but shows the register status as “Assessment in progress”. The CGA certificate portal separately displays “License status: Active”. Because the regulator's own pages conflict on status, this record confirms the exact domain and licensee association but does not automatically certify the licence as currently active.",
  sourceUrl: "https://cga.cw/register/verify/OGL/2024/1451/0918",
  jurisdiction: "Curaçao",
  permittedActivities: ["B2C online casino"],
  checkedAt: "2026-12-10"
});

// The Swedish regulator publishes an official archive of enforcement decisions.
// Extract only domains explicitly named in prohibition / no-licence decision titles.
const swedishArchiveUrl = "https://www.spelinspektionen.se/lagar-regler/olagligt-spel/nyhetsarkiv-olagligt-spel/";
const deniedUrls = [];
try {
  const response = await fetch(swedishArchiveUrl, { headers: { "User-Agent": "SlotVerifier-OpenDataSync/1.0" } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const html = await response.text();
  const anchors = html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi);
  for (const match of anchors) {
    const title = match[2].replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    if (!/förbud|utan licens|saknar licens/i.test(title)) continue;
    const domainsInTitle = title.match(/\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}\b/gi) ?? [];
    let sourceUrl;
    try { sourceUrl = new URL(match[1], swedishArchiveUrl).toString(); } catch { continue; }
    for (const domain of domainsInTitle) {
      const normalized = domain.toLowerCase().replace(/^www\./, "");
      if (normalized.endsWith("spelinspektionen.se")) continue;
      deniedUrls.push({
        domain: normalized,
        regulator: "Swedish Gambling Authority (Spelinspektionen)",
        reason: "The domain is named in an official Swedish prohibition / no-licence decision title. The decision's jurisdiction and scope must be read in the linked source.",
        sourceUrl
      });
    }
  }
} catch (error) {
  console.warn("Swedish enforcement archive could not be refreshed:", error);
}
const uniqueDeniedUrls = [...new Map(deniedUrls.map((entry) => [entry.domain, entry])).values()];

let updatedAt = new Date().toISOString().slice(0, 10);
try {
  const page = await fetch(sourcePage, { headers: { "User-Agent": "SlotVerifier-OpenDataSync/1.0" } });
  const html = await page.text();
  const match = html.match(/Last updated\s*:?\s*(\d{1,2}\s+[A-Za-z]+\s+\d{4})/i);
  if (match) {
    const parsed = new Date(match[1]);
    if (Number.isFinite(parsed.getTime())) updatedAt = parsed.toISOString().slice(0, 10);
  }
} catch { /* the download date remains the fallback snapshot date */ }

const output = {
  updatedAt,
  fetchedAt: new Date().toISOString(),
  source: {
    name: "UK Gambling Commission — Register of gambling businesses",
    registerUrl: sourcePage,
    downloadUrl: "https://www.gamblingcommission.gov.uk/public-register/businesses/download",
    coverage: "Great Britain only. A missing match does not establish that an operator is unlicensed elsewhere."
  },
  operators,
  games: [],
  deniedUrls: uniqueDeniedUrls
};
await mkdir("public/data", { recursive: true });
await writeFile("public/data/ukgc-register.json", JSON.stringify(output));
console.log(`Synced ${operators.length} UKGC licence records and ${uniqueDeniedUrls.length} Swedish regulator warning domains (source date ${updatedAt}).`);
