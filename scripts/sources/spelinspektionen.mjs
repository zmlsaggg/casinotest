import { fetchText, mapSeries } from "../lib/http.mjs";
import { anchors } from "../lib/html.mjs";
import { mkdir, writeFile } from "node:fs/promises";

const saveDebug = async (name, content) => {
  await mkdir(".sync-debug", { recursive: true });
  await writeFile(`.sync-debug/${name}`, content).catch(() => {});
};

const BASE = "https://www.spelinspektionen.se";
const REGISTER = `${BASE}/licens-o-tillstand/licensregister/`;
const MAX_HOLDERS = 700;

const ONLINE_LICENCE = /kommersiellt\s+online/i;

function parseHolderPage(html) {
  const address = html.match(/Adress\s*<\/[^>]+>\s*([\s\S]{2,300}?)<\/div>/i)?.[1]
    ?.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
  const licenceBlocks = [...html.matchAll(/(?:Kommersiellt online|Kommersiellt vadhållning|Allmännytta[^<]*|Statligt[^<]*|Spelprogramvara)\s*((?:19|20)\d{2}-\d{2}-\d{2})\s*t\.o\.m\.\s*((?:19|20)\d{2}-\d{2}-\d{2}|anges inte)/gi)]
    .map((match) => ({ type: match[0].replace(/(?:19|20)\d{2}.*$/s, "").trim(), from: match[1], to: /anges inte/i.test(match[2]) ? undefined : match[2] }));
  const urls = [...new Set(anchors(html, REGISTER)
    .filter((anchor) => /\/licensurl\/\?url=/.test(anchor.url))
    .map((anchor) => {
      try { return decodeURIComponent(new URL(anchor.url).searchParams.get("url") ?? "").toLowerCase(); } catch { return ""; }
    })
    .filter((value) => value && value.includes(".")))];
  const adverse = [...html.matchAll(/(Varning|Anmärkning|Föreläggande|Återkallelse|Återkallad|Sanktionsavgift)[\s\S]{0,220}?Beslut:\s*((?:19|20)\d{2}-\d{2}-\d{2})/g)]
    .map((match) => ({ type: match[1], date: match[2] }));
  return { address, licenceBlocks, urls, adverse };
}

export async function syncSpelinspektionen() {
  const debug = {};
  let listHtml = "";
  for (const candidate of [
    `${REGISTER}`,
    `${REGISTER}?page=1`,
    `${REGISTER}?page=1&tab=1`
  ]) {
    try {
      listHtml = await fetchText(candidate, { timeout: 45_000, browser: true });
    } catch (error) {
      debug[candidate] = `error: ${error.message}`;
      continue;
    }
    const found = (listHtml.match(/licenshallare\/\?id=/g) ?? []).length;
    debug[candidate] = { bytes: listHtml.length, holderLinks: found };
    if (found > 0) break;
  }
  let holderLinks = [...new Set(anchors(listHtml, REGISTER)
    .filter((anchor) => /licenshallare\/\?id=/.test(anchor.url))
    .map((anchor) => anchor.url))];
  if (!holderLinks.length && listHtml.length > 10_000) {
    // Server-rendered fallback: full licensee links may arrive in a JSON payload.
    holderLinks = [...new Set([...listHtml.matchAll(/licenshallare\/?\?id=([A-F0-9]{60,64})/gi)].map((match) => `${REGISTER}licenshallare/?id=${match[1]}`))];
  }
  if (!holderLinks.length) {
    try {
      const api = await fetchText(`https://www.spelinspektionen.se/api/licenseRegistry?licenseTypes=21&licenseTypes=20&tab=2&page=1`, { timeout: 30_000, retries: 0, accept: "application/json", browser: true });
      const ids = [...new Set([...api.matchAll(/"([A-F0-9]{60,64})"/g)].map((match) => match[1]))];
      holderLinks = ids.map((id) => `${REGISTER}licenshallare/?id=${id}`);
      debug.apiIds = ids.length;
    } catch (error) { debug.api = String(error).slice(0, 200); }
  }
  const total = Number(listHtml.match(/Visar\s*<[^>]*>1-40<\/[^>]*>\s*av\s*(\d+)/i)?.[1] ?? holderLinks.length);
  const pagesNeeded = Math.min(Math.ceil(total / 40), 30);

  const allLinks = new Set(holderLinks);
  for (let page = 2; page <= pagesNeeded; page++) {
    const html = await fetchText(`${REGISTER}?page=${page}&tab=1`, { timeout: 45_000, browser: true });
    for (const anchor of anchors(html, REGISTER)) {
      if (/licenshallare\/\?id=/.test(anchor.url)) allLinks.add(anchor.url);
    }
  }

  const holders = [];
  const adverseDecisions = [];
  saveDebug("spelinspektionen-list.html", listHtml);
  const limited = [...allLinks].slice(0, MAX_HOLDERS);
  if (limited[0]) {
    try { saveDebug("spelinspektionen-holder.html", await fetchText(limited[0], { timeout: 30_000, retries: 0 })); } catch (error) { saveDebug("spelinspektionen-holder-error.txt", String(error)); }
  }
  const emptyPages = [];
  saveDebug("spelinspektionen-info.txt", JSON.stringify({ pagesNeeded, allLinks: allLinks.size, total }, null, 2));
  const pages = await mapSeries(limited, async (url) => {
    try {
      const html = await fetchText(url, { timeout: 30_000, retries: 0, browser: true });
      if (!/Kommersiellt online|licenshallare/i.test(html)) return undefined;
      const name = html.match(/<h1[^>]*>([\s\S]{2,160}?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
      if (!name) return undefined;
      return { url, name, ...parseHolderPage(html) };
    } catch (error) { emptyPages.push({ url, error: String(error) }); return undefined; }
  }, 40);
  saveDebug("spelinspektionen-fetch-errors.json", JSON.stringify(emptyPages.slice(0, 40), null, 2));

  const records = [];
  for (const holder of pages.filter(Boolean)) {
    const online = holder.licenceBlocks.filter((block) => ONLINE_LICENCE.test(block.type));
    if (!online.length) continue;
    const domains = holder.urls;
    for (const block of online) {
      records.push({
        id: `SE:${holder.name}:${block.from}`,
        regulator: "SPELINSPEKTIONEN",
        regulatorName: "Spelinspektionen (Swedish Gambling Authority)",
        jurisdiction: "SE",
        licensee: holder.name,
        licenceNumber: "",
        licenceType: block.type,
        activities: [block.type],
        status: "active",
        statusDetail: holder.address ? `Registered address: ${holder.address}` : undefined,
        issued: block.from,
        expires: block.to,
        domains,
        sourceUrl: holder.url,
        checkedAt: new Date().toISOString().slice(0, 10)
      });
    }
    for (const decision of holder.adverse) {
      if (decision.type === "Varning" || decision.type === "Anmärkning") {
        adverseDecisions.push({ licensee: holder.name, date: decision.date, type: decision.type, sourceUrl: holder.url });
      }
    }
  }
  if (!records.length) {
    const error = new Error(`Spelinspektionen produced zero online-casino records (${JSON.stringify(debug).slice(0, 400)})`);
    error.debug = debug;
    throw error;
  }
  return {
    records,
    adverse: adverseDecisions,
    debug: {
      ...debug,
      holderLinks: allLinks.size,
      fetchedHolders: limited.length,
      parsedHolders: pages.filter(Boolean).length,
      listSample: listHtml.replace(/\s+/g, " ").slice(0, 2500),
      holderSample: limited[0] ? (await fetchText(limited[0], { timeout: 20_000, retries: 0 }).catch((error) => String(error))).replace(/\s+/g, " ").slice(0, 4000) : undefined
    },
    info: {
      code: "SPELINSPEKTIONEN",
      name: "Spelinspektionen",
      jurisdiction: "SE",
      coverage: "Licence register of actors holding a valid Swedish licence, including registered gaming-site URLs. Only actors with a current licence appear.",
      sourceUrl: REGISTER,
      licenceCount: records.length,
      status: records.length ? "synced" : "partial",
      note: `Register reports ${total} actors in total across all licence types.`
    }
  };
}
