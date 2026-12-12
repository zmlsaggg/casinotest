/**
 * Probes additional public gambling-licence registers for reachability and
 * shape (HTML, table, operator names, domains). Result: which registers can be
 * ingested like the existing ones.
 */
import { mkdir, writeFile } from "node:fs/promises";

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const targets = [
  ["gibraltar", "https://gamblingdivision.gov.gi/licence-holders"],
  ["alderney", "https://www.gamblingcontrol.org/applications-guidance/egambling-licensees"],
  ["kahnawake", "https://gamingcommission.ca/interactive-gaming/permit-holders/"],
  ["iom", "https://www.isleofmangsc.com/gambling/general-supervision/online-gambling-licensee-register/"],
  ["denmark", "https://www.spillemyndigheden.dk/en/licence-holders"],
  ["jersey", "https://www.jerseygamblingcommission.co.uk/licensees/"],
  ["ontario-agco", "https://www.agco.ca/iGaming/igaming-ontario-operators"],
  ["ontario-igo", "https://igamingontario.ca/en/operators"],
  ["spain-dgoj", "https://www.ordenacionjuego.es/en/operadores"],
  ["michigan", "https://www.michigan.gov/mgcb/online-gaming/operators"],
  ["connecticut", "https://portal.ct.gov/dcp/division-of-special-revenue/online-sports-wagering/online-casino"],
  ["nj-dge", "https://www.nj.gov/oag/ge/onlinegambling.htm"],
  ["lithuania", "https://lpt.lrv.lt/lt/veikla/licencijavimas/licenciju-sarasas"],
  ["latvia", "https://www.iaui.gov.lv/lv/licencesanas-komisija"],
  ["estonia", "https://www.emta.ee/en/business-client/licences/operating-licences-games-chance"],
  ["czech", "https://www.mfcr.cz/cs/rozcestnik/pusobnost-mf/provozovani-hazardnich-her/seznam-provozovatelu"],
  ["romania", "https://onjn.gov.ro/licente/"],
  ["bulgaria", "https://www.nra.bg/bg/za-nas/registri"],
  ["ukraine", "https://www.krail.gov.ua/"],
  ["brazil", "https://www.gov.br/fazenda/pt-br/composicao/orgaos/secretaria-de-premios-e-apostas"],
  ["peru", "https://www.mincetur.gob.pe/licencias-juegos-de-casino"],
  ["colombia", "https://www.coljuegos.gov.co/publicaciones/306930/operadores/"],
  ["switzerland-esbk", "https://www.esbk.admin.ch/esbk/de/home/geldspiele/konzessionen.html"],
  ["malta-register", "https://www.mga.org.mt/licensee-register/"],
  ["austria", "https://www.bmf.gv.at/glucksspiel.html"],
  ["poland", "https://podatki.gov.pl/hazard/"]
];

const results = {};
for (const [name, url] of targets) {
  try {
    const response = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "text/html,*/*" },
      redirect: "follow",
      signal: AbortSignal.timeout(20_000)
    });
    const body = await response.text();
    const text = body.replace(/<script\b[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    const domains = [...new Set([...body.matchAll(/[a-z0-9][a-z0-9-]{1,40}\.(?:com|casino|bet|net|io|eu|se|nl|de|uk|mt|gg|je|im|ca|es|ro|bg|lt|lv|ee|cz|pl|br|pe|co|ch|at|gr|pt)\b/gi)]
      .map((match) => match[0].toLowerCase())
      .filter((domain) => !/google|gstatic|jquery|bootstrap|cloudflare|w3\.org|facebook|twitter|schema|gov\.|\.gov|admin|\.css$/i.test(domain)))];
    results[name] = {
      status: response.status,
      finalUrl: response.url,
      bytes: body.length,
      title: (body.match(/<title[^>]*>([\s\S]{2,140}?)<\/title>/i) ?? [])[1]?.replace(/\s+/g, " ").trim() ?? null,
      kind: /application\/json/i.test(response.headers.get("content-type") ?? "") ? "json" : /<table/i.test(body) ? "table" : /<a\s/i.test(body) ? "links" : "other",
      licenceMentions: (text.match(/licen[cs]e|licenz|konzession|lizenc|licence|licencia/gi) ?? []).length,
      tableRows: (body.match(/<tr\b/gi) ?? []).length,
      anchorCount: (body.match(/<a\b/gi) ?? []).length,
      domainSample: domains.slice(0, 8),
      textSample: text.slice(0, 180)
    };
  } catch (error) {
    results[name] = { error: String(error?.cause?.code ?? error).slice(0, 80) };
  }
}

await mkdir("public/data", { recursive: true });
await writeFile("public/data/licence-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
const pad = (value, width) => String(value ?? "-").padEnd(width);
for (const [name, value] of Object.entries(results)) {
  console.log(
    pad(name, 16), pad(value.status, 4), pad(`${value.bytes ?? 0}B`, 9), pad(value.kind, 6),
    `rows:${pad(value.tableRows, 4)} links:${pad(value.anchorCount, 4)} lic:${pad(value.licenceMentions, 4)}`,
    value.error ?? "",
    value.domainSample?.length ? `→ ${value.domainSample.slice(0, 4).join(",")}` : ""
  );
}
