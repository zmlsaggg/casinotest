import { fetchText, fetchBuffer } from "../lib/http.mjs";
import { anchors, stripTags } from "../lib/html.mjs";
import { pdfPages, itemsToRows } from "../lib/pdf.mjs";

const LANDING = "https://cga.cw/en/133i348441001";

const normalizeDate = (value) => {
  const text = String(value ?? "").trim();
  if (!text || /^n\/?a$/i.test(text)) return undefined;
  const iso = Date.parse(text.replace(/(\d{1,2})-(\w{3})-(\d{2,4})/, "$1 $2 $3"));
  if (!Number.isFinite(iso)) return undefined;
  const date = new Date(iso);
  if (date.getFullYear() < 200) date.setFullYear(date.getFullYear() + 100);
  return date.toISOString().slice(0, 10);
};

const statusOf = (value) => {
  const text = String(value ?? "").trim().toLowerCase();
  if (!text) return "active";
  if (text === "assessment in progress") return "conditional";
  if (text.includes("indefinite")) return "active";
  if (text.includes("expired")) return "expired";
  if (text.includes("revok") || text.includes("suspend") || text.includes("not extended") || text.includes("cancel")) return "adverse";
  return "unknown";
};

function rowsToRegistryObjects(rows) {
  const header = rows.find((row) => row.cells.some((cell) => /license\s*number/i.test(cell)));
  if (!header) return [];
  const columns = header.cells.map((cell) => cell.toLowerCase());
  const findColumn = (pattern) => columns.findIndex((cell) => pattern.test(cell));
  const index = {
    number: findColumn(/license\s*number/),
    licensee: findColumn(/^licensee$/),
    type: findColumn(/company\s*type/),
    registration: findColumn(/registration\s*number/),
    issued: findColumn(/^issued$/),
    expires: findColumn(/^expires$/),
    status: findColumn(/status/)
  };
  const objects = [];
  for (const row of rows) {
    const cells = row.cells;
    const number = cells[index.number] ?? "";
    if (!/^(?:OGL|CGA)\/\d{4}\//i.test(number)) continue;
    objects.push({
      licenceNumber: number.trim(),
      licensee: (cells[index.licensee] ?? "").trim(),
      companyType: (cells[index.type] ?? "").trim(),
      registration: (cells[index.registration] ?? "").trim(),
      issued: normalizeDate(cells[index.issued]),
      expires: normalizeDate(cells[index.expires]),
      status: (cells[index.status] ?? "").trim()
    });
  }
  return objects;
}

export async function syncCga() {
  const landing = await fetchText(LANDING);
  const links = anchors(landing, LANDING).map((anchor) => anchor.url);
  const oglLink = links.filter((url) => /ogl_registry\.pdf$/i.test(url)).sort().pop();
  const enforcementLink = links.filter((url) => /enforcement_register\.pdf$/i.test(url)).sort().pop();
  const certificatesLink = links.filter((url) => /certificates.*\.pdf$/i.test(url)).sort().pop();
  if (!oglLink) throw new Error("CGA OGL registry PDF link not found on landing page");

  const registryObjects = [];
  const buffer = await fetchBuffer(oglLink, { timeout: 120_000 });
  const pages = await pdfPages(buffer);
  for (const items of pages) {
    for (const row of itemsToRows(items)) {
      for (const object of rowsToRegistryObjects([row])) {
        if (object.licensee) registryObjects.push(object);
      }
    }
  }

  const records = registryObjects.map((object) => ({
    id: `CGA:${object.licenceNumber}`,
    regulator: "CGA",
    regulatorName: "Curaçao Gaming Authority",
    jurisdiction: "CW",
    licensee: object.licensee,
    licenceNumber: object.licenceNumber,
    licenceType: object.companyType || undefined,
    status: statusOf(object.status),
    statusDetail: object.status ? `Register status: ${object.status}` : undefined,
    issued: object.issued,
    expires: object.expires,
    domains: [],
    sourceUrl: "https://cga.cw/en/133i348441001",
    checkedAt: new Date().toISOString().slice(0, 10)
  }));

  const enforcement = [];
  if (enforcementLink) {
    try {
      const enforcementPages = await pdfPages(await fetchBuffer(enforcementLink, { timeout: 90_000 }));
      for (const items of enforcementPages) {
        for (const row of itemsToRows(items)) {
          const cells = row.cells;
          const licenceIndex = cells.findIndex((cell) => /^OGL\/|^CGA\//.test(cell));
          if (licenceIndex === -1) continue;
          const licensee = cells.slice(licenceIndex + 1, licenceIndex + 4).find((cell) => /[a-z]/i.test(cell) && !/^\d{3,}$/.test(cell)) ?? "";
          const status = cells.find((cell) => /revok|suspend|not extended|cancel/i.test(cell)) ?? "Adverse action";
          const date = cells.find((cell) => /\d{4}/.test(cell) && /jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec/i.test(cell));
          enforcement.push({
            licenceNumber: cells[licenceIndex].trim(),
            licensee: licensee.trim(),
            reason: `The Curaçao Gaming Authority enforcement register records this licence as “${status}”${date ? ` with effect from ${date}` : ""}.`,
            date: normalizeDate(date),
            sourceUrl: enforcementLink
          });
        }
      }
    } catch (error) {
      console.warn("CGA enforcement register unavailable:", error.message);
    }
  }

  const approvedCertificateHolders = [];
  if (certificatesLink) {
    try {
      const certificatePages = await pdfPages(await fetchBuffer(certificatesLink, { timeout: 90_000 }));
      for (const items of certificatePages) {
        for (const row of itemsToRows(items)) {
          const joined = row.cells.join(" ");
          if (!/TSL|ADR/i.test(joined)) continue;
          approvedCertificateHolders.push(joined.replace(/\s+/g, " ").trim());
        }
      }
    } catch (error) {
      console.warn("CGA certificate list unavailable:", error.message);
    }
  }

  return {
    records,
    enforcement,
    info: {
      code: "CGA",
      name: "Curaçao Gaming Authority",
      jurisdiction: "CW",
      coverage: "Online gaming licence registry (licensee, licence number, B2C/B2B type, issue and expiry dates, register status) and the licence enforcement register.",
      sourceUrl: "https://cga.cw/en/133i348441001",
      licenceCount: records.length,
      status: records.length ? "synced" : "unavailable",
      note: approvedCertificateHolders.length ? `Approved test labs / ADR bodies: ${approvedCertificateHolders.length}.` : undefined
    },
    sourcePdf: oglLink
  };
}

export async function cgaLicenceByNumber(licenceNumber) {
  const safe = String(licenceNumber).trim();

  if (!/^(?:OGL|CGA)\/[0-9]{4}\/[0-9]{1,5}\/[0-9]{3,4}$/i.test(safe)) return undefined;
  const html = await fetchText(`https://cga.cw/register/verify/${safe}`, { timeout: 20_000 });
  const text = stripTags(html);
  const holder = text.match(/License holder\s*([A-Za-z0-9 .,'&()\-]{2,80})/i)?.[1]?.trim();
  const status = text.match(/Status\s*(Assessment in progress|Active|Expired|Revoked|Suspended|Indefinite)/i)?.[1];
  const domains = [...text.matchAll(/^\s*\*{0,2}([a-z0-9.-]+\.[a-z]{2,})\*{0,2}\s+Approved\s*$/gim)].map((match) => match[1].toLowerCase());
  if (!holder && !status) return undefined;
  return { licenceNumber: safe, licensee: holder, status, domains, sourceUrl: `https://cga.cw/register/verify/${safe}` };
}
