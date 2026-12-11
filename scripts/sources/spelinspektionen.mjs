import { fetchText } from "../lib/http.mjs";
import { readXlsxRows, pickAlias } from "../lib/xlsx.mjs";

const EXPORT = "https://www.spelinspektionen.se/api/export/licenseRegistryExcel";
const REGISTER = "https://www.spelinspektionen.se/licens-o-tillstand/licensregister/";

const ONLINE = /kommersiellt\s*online/i;

const normalizeDate = (value) => {
  const text = String(value ?? "").trim();
  if (!text || /anges inte/i.test(text)) return undefined;
  const match = text.match(/(\d{1,2})[./\s-]([a-zåäö]+|\d{1,2})[./\s-](\d{2,4})/i);
  if (!match) {
    const parsed = Date.parse(text);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString().slice(0, 10) : undefined;
  }
  const months = ["jan", "feb", "mar", "apr", "maj", "jun", "jul", "aug", "sep", "okt", "nov", "dec"];
  const month = months.findIndex((name) => match[2].toLowerCase().startsWith(name));
  const year = Number(match[3].length === 2 ? `20${match[3]}` : match[3]);
  if (month === -1) return undefined;
  return new Date(Date.UTC(year, month, Number(match[1]))).toISOString().slice(0, 10);
};

const normalizeDomains = (value) => [...new Set(String(value ?? "")
  .split(/[,;\s]+/)
  .map((item) => item.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/[/?#].*$/, "").trim())
  .filter((item) => /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(item)))];

export async function syncSpelinspektionen() {
  const debug = {};
  let buffer;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60_000);
    const response = await fetch(EXPORT, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,*/*",
        Referer: REGISTER
      },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    buffer = await response.arrayBuffer();
    debug.bytes = buffer.byteLength;
  } catch (error) {
    debug.error = String(error).slice(0, 200);
    const failure = new Error(`Spelinspektionen Excel export unavailable (${debug.error})`);
    failure.debug = debug;
    throw failure;
  }

  const rows = readXlsxRows(buffer);
  debug.rows = rows.length;
  debug.headers = rows[0] ? Object.keys(rows[0]) : [];
  const records = [];
  for (const row of rows) {
    const licensee = pickAlias(row, "Spelaktör", "Spelaktor", "Aktör", "Aktor", "Speloperatör", "Operator", "Namn", "Spelbolag");
    const licenceType = pickAlias(row, "Licenstyp", "LicensTyp", "Licens", "Spelform", "Typ");
    if (!licensee || !licenceType || !ONLINE.test(licenceType)) continue;
    const domains = normalizeDomains(pickAlias(row, "Webbadress", "Webbadresser", "Webbplats", "Spelsajt", "URL", "Domän", "Doman"));
    const from = normalizeDate(pickAlias(row, "Licens från och med", "Licens från", "Licens fr.o.m", "Licens fr o m", "Från och med", "Giltig från", "Startdatum", "From"));
    const to = normalizeDate(pickAlias(row, "Licens till och med", "Licens till", "Licens t.o.m", "Licens t o m", "Till och med", "Giltig till", "Slutdatum", "To"));
    const status = pickAlias(row, "Status", "Licensstatus");
    records.push({
      id: `SE:${licensee}:${licenceType}:${from ?? "na"}`,
      regulator: "SPELINSPEKTIONEN",
      regulatorName: "Spelinspektionen (Swedish Gambling Authority)",
      jurisdiction: "SE",
      licensee,
      licenceNumber: "",
      licenceType: licenceType || undefined,
      activities: [licenceType],
      status: /återkall|indrag|suspend|revok/i.test(status) ? "adverse" : /vilande|paus/i.test(status) ? "unknown" : "active",
      statusDetail: status ? `Register status: ${status}` : undefined,
      issued: from,
      expires: to,
      domains,
      sourceUrl: REGISTER,
      checkedAt: new Date().toISOString().slice(0, 10)
    });
  }
  if (!records.length) {
    const error = new Error(`Spelinspektionen produced zero online-casino records (rows=${rows.length}, headers=${JSON.stringify(debug.headers)})`);
    error.debug = debug;
    throw error;
  }
  return {
    records,
    info: {
      code: "SPELINSPEKTIONEN",
      name: "Spelinspektionen",
      jurisdiction: "SE",
      coverage: "Official Excel export of the Swedish licence register: licensee, licence type, validity dates, status and registered gaming-site URLs. Only actors holding a valid licence appear.",
      sourceUrl: REGISTER,
      licenceCount: records.length,
      status: "synced",
      note: `${rows.length} register rows read from the official export; online-casino licences only.`
    },
    debug
  };
}
