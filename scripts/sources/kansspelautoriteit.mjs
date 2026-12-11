import { fetchText, mapSeries } from "../lib/http.mjs";
import { anchors } from "../lib/html.mjs";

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
  const licenceNumbers = [...new Set([...text.matchAll(/\b\d{4}\/\d{2}\.\d{3}\.\d{3}\b/g)].map((match) => match[0]))];
  const brands = [...new Set([...text.matchAll(/Merken?\s*\n([^\n]{1,80})/g)].flatMap((match) => match[1].split(/[,;]/).map((brand) => brand.trim()).filter(Boolean)))];
  const sitesBlock = text.match(/Websites?\s*\n([^\n]{1,300})/i)?.[1] ?? "";
  const domains = [...new Set([...sitesBlock.matchAll(DOMAIN_PATTERN)].map((match) => match[0].toLowerCase()))];
  const name = html.match(/<h1[^>]*>([\s\S]{2,140}?)<\/h1>/i)?.[1]?.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  const status = /Ingetrokken|Geschorst|Vervallen/i.test(text) ? "adverse" : "active";
  return { name, licenceNumbers, brands, domains, status };
}

export async function syncKansspelautoriteit() {
  const index = await fetchText(SOURCE, { timeout: 45_000 });
  const links = [...new Set(anchors(index, SOURCE)
    .filter((anchor) => /\/kansspelwijzer\/\d+$/.test(anchor.url))
    .map((anchor) => anchor.url))];
  const limited = links.slice(0, MAX_PROVIDERS);
  const providers = (await mapSeries(limited, async (url) => {
    try {
      const html = await fetchText(url, { timeout: 25_000, retries: 0 });
      const parsed = parseProvider(html);
      return parsed.name && parsed.domains.length ? { url, ...parsed } : undefined;
    } catch { return undefined; }
  }, 40)).filter(Boolean);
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
        domains: [domain],
        sourceUrl: provider.url,
        checkedAt: new Date().toISOString().slice(0, 10)
      });
    }
  }
  if (!records.length) throw new Error("Kansspelwijzer produced zero records");
  return {
    records,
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
