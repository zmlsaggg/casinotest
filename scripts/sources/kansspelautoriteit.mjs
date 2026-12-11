import { fetchText, mapSeries } from "../lib/http.mjs";
import { anchors, parseHtml } from "../lib/html.mjs";
import { mkdir, writeFile } from "node:fs/promises";

const saveDebug = async (name, content) => {
  await mkdir(".sync-debug", { recursive: true });
  await writeFile(`.sync-debug/${name}`, content).catch(() => {});
};

const SOURCE = "https://openovergokken.nl/kansspelwijzer";
const MAX_PROVIDERS = 700;

const DOMAIN_PATTERN = /\b(?:[a-z0-9][a-z0-9-]*\.)+(?:nl|com|eu|de|be|io|co|net|org)\b/gi;

function parseProvider(html) {
  const text = html
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, "\n")
    .replace(/&amp;/g, "&").replace(/&nbsp;/g, " ")
    .split("\n").map((line) => line.trim()).filter(Boolean).join("\n");
  const licenceNumbers = [...new Set([
    ...[...text.matchAll(/\b\d{4}\/\d{2}\.\d{3}\.\d{3}\b/g)].map((match) => match[0]),
    ...[...text.matchAll(/Nummer vergunning\s*\n?\s*(\d{3,6})/gi)].map((match) => match[1])
  ])];
  const validity = text.match(/Geldig\s*\n?\s*(\d{1,2} [a-z]+ \d{4})\s*[–-]\s*(\d{1,2} [a-z]+ \d{4})/i);
  const brands = [...new Set([...text.matchAll(/Merken?\s*\n([^\n]{1,80})/g)].flatMap((match) => match[1].split(/[,;]/).map((brand) => brand.trim()).filter(Boolean)))];
  const sections = text.split(/\n(?=Website[s]?\s*\n)/i);
  const sitesBlock = sections.find((section) => /^Website[s]?\s*\n/i.test(section))?.split(/\n(?=Gegevens|Vergunning|Producten|Contact)/i)[0] ?? "";
  const domains = [...new Set([...sitesBlock.matchAll(DOMAIN_PATTERN)].map((match) => match[0].toLowerCase()))];
  const name = html.match(/<h1[^>]*>([\s\S]{2,140}?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  const status = /Ingetrokken|Geschorst|Vervallen/i.test(text) ? "adverse" : "active";
  const nlDate = (value) => {
    const months = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
    const match = /^(\d{1,2}) ([a-z]+) (\d{4})$/i.exec(String(value ?? "").trim());
    if (!match) return undefined;
    const month = months.findIndex((name) => name === match[2].toLowerCase());
    if (month === -1) return undefined;
    return new Date(Date.UTC(Number(match[3]), month, Number(match[1]))).toISOString().slice(0, 10);
  };
  return {
    name,
    licenceNumbers,
    brands,
    domains,
    status,
    issued: nlDate(validity?.[1]),
    expires: nlDate(validity?.[2])
  };
}

export async function syncKansspelautoriteit() {
  const debug = {};
  let index = "";
  for (const candidate of [SOURCE + "/", SOURCE, "https://www.kansspelautoriteit.nl/kansspelwijzer/", "https://kansspelautoriteit.nl/kansspelwijzer/"]) {
    try {
      index = await fetchText(candidate, { timeout: 30_000, retries: 0, browser: true });
      debug[candidate] = { bytes: index.length, links: (index.match(/kansspelwijzer\/\d+/g) ?? []).length };
      if (index.length > 1000) break;
    } catch (error) {
      debug[candidate] = `error: ${error.message}`;
    }
  }
  if (!index) throw new Error(`Kansspelwijzer unreachable: ${JSON.stringify(debug)}`);
  saveDebug("kansspelwijzer-index.html", index);
  const dom = parseHtml(index);
  const apiHost = dom.select("script", (attrs) => Boolean(attrs.src)).map((element) => element.attrs.src).find((src) => /^https?:\/\//.test(src));
  let providers;
  if (apiHost) {
    // The Kansspelwijzer front end hydrates from a public JSON endpoint.
    const origin = new URL(apiHost).origin;
    providers = [];
    for (const path of ["/api/operators", "/api/providers", "/api/kansspelwijzer", "/wp-json/wp/v2/kansspelwijzer?per_page=100"]) {
      try {
        const response = await fetchText(origin + path, { timeout: 25_000, retries: 0, accept: "application/json" });
        saveDebug(`kansspelwijzer-api${path.replace(/[^a-z0-9]/gi, "_")}.json`, response.slice(0, 200_000));
        const parsed = JSON.parse(response);
        const list = Array.isArray(parsed) ? parsed : parsed.items ?? parsed.results ?? parsed.data;
        if (!Array.isArray(list) || !list.length) continue;
        for (const entry of list) {
          const sites = [entry.websites, entry.website, entry.url, entry.domains].flat().filter(Boolean);
          const domains = [...new Set(sites.map((site) => String(site).toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")).filter((site) => site.includes(".")))];
          if (!domains.length) continue;
          providers.push({
            name: entry.name ?? entry.title ?? entry.provider,
            licenceNumbers: [entry.licence_number ?? entry.licenceNumber ?? entry.number].filter(Boolean),
            brands: entry.brands ?? [],
            domains,
            status: /ingetrokken|geschorst|vervallen/i.test(String(entry.status ?? "")) ? "adverse" : "active",
            url: entry.link ?? SOURCE
          });
        }
        if (providers.length) break;
      } catch { /* endpoint discovery is best effort */ }
    }
  }
  if (!providers?.length) {
    // Provider detail pages are server-rendered; discover their IDs via navigation and sitemap.
    let links = [...new Set([
      ...anchors(index, SOURCE).map((anchor) => anchor.url).filter((url) => /\/kansspelwijzer\/\d+$/.test(url)),
      ...parseHtml(index).elements.filter((element) => /\/kansspelwijzer\/\d+/.test(element.attrs["data-href"] ?? element.attrs.href ?? "")).map((element) => element.attrs["data-href"] ?? element.attrs.href)
    ])];
    if (!links.length) {
      try {
        const sitemap = await fetchText("https://openovergokken.nl/sitemap.xml", { timeout: 30_000, retries: 0 });
        links = [...new Set([...sitemap.matchAll(/https:\/\/openovergokken\.nl\/kansspelwijzer\/\d+/g)].map((match) => match[0]))];
        debug.sitemapProviders = links.length;
      } catch (error) { debug.sitemap = String(error).slice(0, 160); }
    }
    const limited = links.slice(0, MAX_PROVIDERS);
    providers = (await mapSeries(limited, async (url) => {
      try {
        const html = await fetchText(url, { timeout: 25_000, retries: 0, browser: true });
        const parsed = parseProvider(html);
        if (!parsed.domains.length) parsed.domains = [...new Set([...html.matchAll(/\b[a-z0-9][a-z0-9-]*\.(?:nl|com|eu|be|de)\b/gi)].map((match) => match[0].toLowerCase()).filter((domain) => !/openovergokken|kansspelautoriteit|google|apple|play\.google|schema|w3\.org/.test(domain)))];
        return parsed.name && parsed.domains.length ? { url, ...parsed } : undefined;
      } catch { return undefined; }
    }, 40)).filter(Boolean);
  }
  const records = [];
  for (const provider of providers) {
    for (const domain of provider.domains) {
      records.push({
        id: `KSA:${provider.name}:${domain}`,
        regulator: "KSA",
        regulatorName: "Kansspelautoriteit",
        jurisdiction: "NL",
        licensee: provider.name,
        tradingNames: provider.brands,
        licenceNumber: provider.licenceNumbers[0] ?? "",
        licenceType: "Dutch remote gambling licence",
        activities: ["Online casino / sports betting"],
        status: provider.status,
        issued: provider.issued,
        expires: provider.expires,
        domains: [domain],
        sourceUrl: provider.url,
        checkedAt: new Date().toISOString().slice(0, 10)
      });
    }
  }
  if (!records.length) {
    debug.indexSample = index.replace(/\s+/g, " ").slice(0, 1200);
    const error = new Error(`Kansspelwijzer produced zero records (${JSON.stringify(debug).slice(0, 400)})`);
    error.debug = debug;
    throw error;
  }
  saveDebug("kansspelwijzer-providers.json", JSON.stringify(providers.slice(0, 5), null, 2));
  debug.indexSample = index.replace(/\s+/g, " ").slice(0, 1500);
  debug.providerSample = JSON.stringify(providers.slice(0, 2));
  return {
    records,
    debug,
    info: {
      code: "KSA",
      name: "Kansspelautoriteit",
      jurisdiction: "NL",
      coverage: "Kansspelwijzer register of providers permitted to offer gambling in the Netherlands, including their websites and licence numbers.",
      sourceUrl: SOURCE,
      licenceCount: records.length,
      status: "synced"
    }
  };
}
