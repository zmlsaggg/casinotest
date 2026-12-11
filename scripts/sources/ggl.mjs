import { fetchText } from "../lib/http.mjs";
import { decodeEntities } from "../lib/html.mjs";

const SOURCE = "https://www.gluecksspiel-behoerde.de/de/fuer-spielende/uebersicht-erlaubter-anbieter-whitelist";

const ONLINE_ACTIVITY = /Virtuelle Automatenspiele|Online-Poker|Online-Casinospiele|Sportwetten|Pferdewetten im Internet/i;

function parseProviders(html) {
  const providers = [];
  const items = html.split(/<li\s+gglwhitelist-g-ids=/i).slice(1);
  for (const item of items) {
    const name = decodeEntities(item.match(/<span class="ggl-wl-check-to-highlight">([\s\S]{2,140}?)<\/span>/)?.[1] ?? "")
      .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    if (!name) continue;
    const activityBlocks = [...item.matchAll(/<h3 class="uk-text-bold">([\s\S]{2,80}?)<\/h3>/g)].map((match) => match[1].trim());
    const domains = [...new Set([...item.matchAll(/<span class="ggl-wl-check-to-highlight">([a-z0-9][a-z0-9.-]+\.[a-z]{2,})<\/span>/gi)]
      .map((match) => match[1].toLowerCase())
      .filter((domain) => !domain.includes("gluecksspiel-behoerde")))];
    const authority = item.match(/Zuständigkeit:<\/th>\s*<td>([\s\S]{2,120}?)<\/td>/i)?.[1]?.replace(/<[^>]+>/g, "").trim();
    const firstLicence = item.match(/Erstmaliges Erlaubnisdatum:[\s\S]{0,200}?ggl-wl-check-to-highlight">([\d.]{8,10})/i)?.[1];
    const followLicence = item.match(/Folgeerlaubnisdatum:[\s\S]{0,200}?ggl-wl-check-to-highlight">([\d.]{8,10})/i)?.[1];
    if (!domains.length) continue;
    providers.push({ name, activities: activityBlocks, domains, authority, firstLicence, followLicence });
  }
  return providers;
}

const toIso = (value) => {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(String(value ?? "").trim());
  return match ? `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}` : undefined;
};

export async function syncGgl() {
  const html = await fetchText(SOURCE, { timeout: 60_000, browser: true });
  const lastUpdated = html.match(/Zuletzt aktualisiert am:\s*([0-9.]{8,10})/i)?.[1];
  const providers = parseProviders(html).filter((provider) => provider.activities.some((activity) => ONLINE_ACTIVITY.test(activity)));
  const records = [];
  const seen = new Set();
  for (const provider of providers) {
    for (const domain of provider.domains) {
      const key = `${provider.name}|${domain}`;
      if (seen.has(key)) continue;
      seen.add(key);
      records.push({
        id: `GGL:${provider.name}:${domain}`,
        regulator: "GGL",
        regulatorName: "Gemeinsame Glücksspielbehörde der Länder",
        jurisdiction: "DE",
        licensee: provider.name,
        licenceNumber: "",
        licenceType: "German federal whitelist (§ 9(8) GlüStV 2021)",
        activities: provider.activities,
        status: "active",
        statusDetail: provider.authority ? `Competent authority: ${provider.authority}` : undefined,
        issued: toIso(provider.firstLicence),
        expires: undefined,
        domains: [domain],
        sourceUrl: SOURCE,
        checkedAt: new Date().toISOString().slice(0, 10)
      });
    }
  }
  if (!records.length) {
    const error = new Error(`GGL whitelist produced zero records (providers parsed: ${parseProviders(html).length})`);
    error.debug = { bytes: html.length, providers: parseProviders(html).length };
    throw error;
  }
  return {
    records,
    info: {
      code: "GGL",
      name: "Gemeinsame Glücksspielbehörde der Länder",
      jurisdiction: "DE",
      coverage: "Official German whitelist of licensed gambling providers and their approved domains. The regulator last updated the list on " + (lastUpdated ?? "an unknown date") + ".",
      sourceUrl: SOURCE,
      licenceCount: records.length,
      status: "synced"
    },
    debug: { providers: providers.length, domains: records.length, bytes: html.length }
  };
}
