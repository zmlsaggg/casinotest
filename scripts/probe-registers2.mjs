/**
 * Round 2 for the registers that answered: dump the table/anchor structure of
 * the Kahnawake permit register, the Alderney eGambling licensees and the Danish
 * licence-holder list so each can be turned into a parser.
 */
import { mkdir, writeFile } from "node:fs/promises";

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const pages = [
  ["kahnawake", "https://gamingcommission.ca/interactive-gaming/permit-holders/"],
  ["alderney", "https://www.gamblingcontrol.org/applications-guidance/egambling-licensees"],
  ["denmark", "https://www.spillemyndigheden.dk/en/licence-holders"]
];

const out = {};
for (const [name, url] of pages) {
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(30_000) });
    const html = await response.text();
    const tables = [...html.matchAll(/<table\b[\s\S]*?<\/table>/gi)].map((match) => match[0]);
    const firstTable = tables[0] ?? "";
    const headerRow = firstTable.match(/<tr\b[\s\S]*?<\/tr>/i)?.[0] ?? "";
    const bodyRows = [...firstTable.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)].slice(1, 5).map((match) => match[0].replace(/\s+/g, " ").slice(0, 900));
    const anchors = [...html.matchAll(/<a\b([^>]*)>([\s\S]{0,90}?)<\/a>/gi)]
      .map((match) => ({ attrs: match[1].replace(/\s+/g, " ").slice(0, 200), text: match[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() }))
      .filter((anchor) => anchor.text.length >= 2)
      .slice(0, name === "alderney" ? 20 : 10);
    const domains = [...new Set([...html.matchAll(/\b(?:www\.)?([a-z0-9][a-z0-9-]{1,40}\.(?:com|net|io|ca|dk|gg|mt|org|eu|bet|casino|se|de|nl|co\.uk))\b/gi)]
      .map((match) => match[1].toLowerCase())
      .filter((domain) => !/gamingcommission|gamblingcontrol|spillemyndigheden|google|w3\.org|schema|fontawesome|adobe/i.test(domain)))] ;
    out[name] = {
      url, status: response.status, bytes: html.length,
      tableCount: tables.length,
      htmlClassHints: [...new Set([...html.matchAll(/class="([a-z0-9 _-]{3,80})"/gi)].map((match) => match[1]).filter((value) => /table|list|operator|licen|holder|permit/i.test(value)))].slice(0, 12),
      headerRow: headerRow.replace(/\s+/g, " ").slice(0, 700),
      bodyRows,
      anchors,
      domainCount: domains.length,
      domainSample: domains.slice(0, 12)
    };
  } catch (error) {
    out[name] = { url, error: String(error?.cause?.code ?? error).slice(0, 100) };
  }
}

await mkdir("public/data", { recursive: true });
await writeFile("public/data/register-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), out }, null, 2));
for (const [name, value] of Object.entries(out)) {
  console.log("==", name, value.status ?? value.error, `${value.bytes ?? 0}B`, "tables:", value.tableCount, "domains:", value.domainCount);
  console.log("  header:", (value.headerRow ?? "").slice(0, 300));
  console.log("  row:", (value.bodyRows?.[0] ?? "").slice(0, 400));
  console.log("  anchors:", (value.anchors ?? []).slice(0, 6).map((anchor) => `${anchor.text}→${anchor.attrs.match(/href="([^"]+)/)?.[1] ?? ""}`).join(" | ").slice(0, 400));
  console.log("  domains:", (value.domainSample ?? []).slice(0, 8).join(", "));
}
