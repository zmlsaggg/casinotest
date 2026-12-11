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

const ROW_PATTERN = /^(?:\d{1,3}\s+)?((?:OGL|CGA)\/\d{4}\/\d{1,5}\/\d{3,4})\s+(.+?)\s+(B2C|B2B)\s+(\d{3,8})\s+(\d{1,2}-[A-Za-z]{3}-\d{2,4})\s+(N\/A|\d{1,2}-[A-Za-z]{3}-\d{2,4})\s*(.*)$/i;

/** The CGA registry PDF is a visual table: reconstruct full rows from text items. */
function rowsToRegistryObjects(rows) {
  const objects = [];
  for (const row of rows) {
    const joined = row.cells.join(" ").replace(/\s+/g, " ").trim();
    const match = ROW_PATTERN.exec(joined);
    if (!match) continue;
    objects.push({
      licenceNumber: match[1].trim(),
      licensee: match[2].trim(),
      companyType: match[3].trim(),
      registration: match[4].trim(),
      issued: normalizeDate(match[5]),
      expires: normalizeDate(match[6]),
      status: match[7].trim()
    });
  }
  return objects;
}

const KNOWN_CGA_PDFS = {
  ogl: "https://gamingcontrol.spin-cdn.com/media/license_registry/20261211_20261211_ogl_registry.pdf",
  enforcement: "https://gamingcontrol.spin-cdn.com/media/license_registry/20261112_20261112_enforcement_register.pdf",
  certificates: "https://gamingcontrol.spin-cdn.com/media/license_registry/20260831_20260831_list_of_certificates_holder_acc_art_517_lok.pdf"
};

export async function syncCga() {
  let oglLink, enforcementLink, certificatesLink;
  try {
    const landing = await fetchText(LANDING, { browser: true });
    const links = anchors(landing, LANDING).map((anchor) => anchor.url);
    oglLink = links.filter((url) => /ogl_registry\.pdf$/i.test(url)).sort().pop();
    enforcementLink = links.filter((url) => /enforcement_register\.pdf$/i.test(url)).sort().pop();
    certificatesLink = links.filter((url) => /certificates.*\.pdf$/i.test(url)).sort().pop();
  } catch (error) {
    console.warn("CGA landing page unavailable, using last published registry URL:", String(error).slice(0, 200));
  }
  // Fallback: the CGA publishes dated files; probe the most recent dates.
  if (!oglLink) {
    const today = new Date();
    for (let offset = 0; offset < 12 && !oglLink; offset++) {
      const date = new Date(today.getTime() - offset * 86_400_000);
      const stamp = date.toISOString().slice(0, 10).replace(/-/g, "");
      const candidate = `https://gamingcontrol.spin-cdn.com/media/license_registry/${stamp}_${stamp}_ogl_registry.pdf`;
      const head = await fetch(candidate, { method: "GET", headers: { "User-Agent": "Mozilla/5.0", Range: "bytes=0-64" } }).catch(() => undefined);
      if (head?.ok || head?.status === 206) oglLink = candidate;
    }
  }
  oglLink ??= KNOWN_CGA_PDFS.ogl;
  enforcementLink ??= KNOWN_CGA_PDFS.enforcement;
  certificatesLink ??= KNOWN_CGA_PDFS.certificates;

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
    debug: { pages: pages.length, rowsScanned: pages.reduce((sum, items) => sum + itemsToRows(items).length, 0) },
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
  const sourceUrl = `https://cga.cw/register/verify/${safe}`;
  try {
    const html = await fetchText(sourceUrl, { timeout: 20_000, retries: 0, browser: true });
    const text = stripTags(html).replace(/\s+/g, " ");
    if (!/licen[cs]e holder|approved domains|assessment in progress/i.test(text)) return undefined;
    const segment = text.split(/Approved domains/i)[0] ?? text;
    const licensee = segment.match(/License holder\s*([A-Za-z0-9 .,'&()\-]{2,90})/i)?.[1]
      ?.replace(/\b(License number|Type|Status|Issued).*$/i, "").trim();
    const status = text.match(/Status\s*(Assessment in progress|Active|Expired|Revoked|Suspended|Indefinite)/i)?.[1];
    const domainsBlock = text.match(/Approved domains([\s\S]{0,4000}?)License holder/i)?.[1] ?? "";
    const domains = [...new Set([...domainsBlock.matchAll(/\b([a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+\.[a-z]{2,})\b/gi)]
      .map((match) => match[1].toLowerCase())
      .filter((domain) => !domain.includes("cga.cw")))];
    if (!licensee && !status && !domains.length) return undefined;
    return { licenceNumber: safe, licensee, status, domains, sourceUrl };
  } catch {
    return undefined;
  }
}
