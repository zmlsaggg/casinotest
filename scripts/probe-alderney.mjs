/** Alderney: dump two full repeater rows, company + website cells, to fix the parser. */
import { writeFile } from "node:fs/promises";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const html = await (await fetch("https://www.gamblingcontrol.org/applications-guidance/egambling-licensees", { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) })).text();
const rows = [...html.matchAll(/<div role="listitem"[\s\S]{0,9000}?(?=<div role="listitem"|<\/main>)/gi)].map((m) => m[0]);
const clean = (value) => value.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
const summarise = (row) => {
  const cells = [...row.matchAll(/<div[^>]*data-testid="richTextElement"[^>]*>([\s\S]*?)<\/div><\/div>/gi)].map((m) => clean(m[1]));
  const company = row.match(/Company Name \(Licence Category\)[\s\S]{0,600}?<h1[^>]*>([\s\S]{2,120}?)<\/h1>/i)?.[1];
  const siteCell = row.match(/Website[\s\S]{0,900}?href="(https?:\/\/[^"]+)"[^>]*>([\s\S]{0,120}?)<\/a>/i);
  const bareText = row.match(/Website<\/span><\/p><\/div>[\s\S]{0,700}?<span[^>]*>([a-z0-9][a-z0-9.:/-]{4,90})<\/span>/i)?.[1];
  const links = [...row.matchAll(/href="(https?:\/\/(?!www\.gamblingcontrol)[^"]{6,90})"/gi)].map((m) => m[1]).slice(0, 8);
  return { cells: cells.slice(0, 6), company: company ? clean(company) : null, siteLink: siteCell ? [siteCell[1], clean(siteCell[2])] : null, bareText: bareText ?? null, links };
};
const out = { rows: rows.length, samples: rows.slice(0, 4).map(summarise) };
await writeFile("public/data/alderney-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), ...out }, null, 2));
console.log("rows", rows.length);
for (const sample of out.samples) console.log(JSON.stringify(sample));
