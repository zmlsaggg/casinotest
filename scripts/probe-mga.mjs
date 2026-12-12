/**
 * MGA licensee register: the public page embeds a searchable table through an
 * iframe/JSON endpoint. Find out which one so the MGA register can be ingested
 * like UKGC/CGA instead of only contributing an "unauthorised" warning list.
 */
import { mkdir, writeFile } from "node:fs/promises";

const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const PAGE = "https://www.mga.org.mt/licensee-hub/licensee-register/";

const get = async (url, accept = "text/html") => {
  const response = await fetch(url, { headers: { "User-Agent": UA, Accept: accept }, redirect: "follow", signal: AbortSignal.timeout(25_000) });
  return { status: response.status, contentType: response.headers.get("content-type"), body: await response.text(), url: response.url };
};

const out = {};
try {
  const page = await get(PAGE);
  const iframes = [...page.body.matchAll(/<iframe\b[^>]*src="([^"]+)"/gi)].map((match) => match[1]);
  const scripts = [...page.body.matchAll(/<script\b[^>]*src="([^"]+)"/gi)].map((match) => match[1]);
  const jsonHints = [...new Set([...page.body.matchAll(/["'](https?:\/\/[^"']*(?:api|json|register|licensee)[^"']{0,120})["']/gi)].map((match) => match[1]))];
  const tables = (page.body.match(/<table\b/gi) ?? []).length;
  out.page = { status: page.status, bytes: page.body.length, iframes, tableCount: tables, jsonHints: jsonHints.slice(0, 12), scripts: scripts.slice(0, 12) };
  // Any inline data blob?
  const blob = page.body.match(/var\s+\w*(?:licensee|register|data)\w*\s*=\s*(\[[\s\S]{80,4000}?\]);/i);
  out.page.inlineDataSample = blob ? blob[1].slice(0, 400) : null;

  const candidates = [
    ...iframes.filter((src) => /^https?:/.test(src)),
    ...jsonHints.filter((hint) => !/\.(css|js|png|jpg|svg)$/i.test(hint)).slice(0, 6),
    "https://www.mga.org.mt/wp-json/mga/v1/licensees",
    "https://www.mga.org.mt/wp-json/wp/v2/licensees?per_page=5"
  ];
  out.candidates = {};
  for (const url of [...new Set(candidates)].slice(0, 8)) {
    try {
      const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json,text/html" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
      const body = await response.text();
      out.candidates[url] = {
        status: response.status,
        contentType: response.headers.get("content-type"),
        bytes: body.length,
        sample: body.slice(0, 500).replace(/\s+/g, " ")
      };
    } catch (error) {
      out.candidates[url] = { error: String(error?.cause?.code ?? error).slice(0, 80) };
    }
  }
} catch (error) {
  out.page = { error: String(error?.cause?.code ?? error).slice(0, 120) };
}

await mkdir("public/data", { recursive: true });
await writeFile("public/data/mga-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), ...out }, null, 2));
console.log("page", out.page?.status ?? out.page?.error, `${out.page?.bytes ?? 0}B`, "iframes:", out.page?.iframes?.length ?? 0, "tables:", out.page?.tableCount ?? 0);
console.log("iframes:", (out.page?.iframes ?? []).join(" ").slice(0, 300));
console.log("json hints:", (out.page?.jsonHints ?? []).join(" ").slice(0, 400));
for (const [url, value] of Object.entries(out.candidates ?? {})) {
  console.log("-", url.slice(0, 90), value.status ?? value.error, `${value.bytes ?? 0}B`, (value.sample ?? "").slice(0, 160));
}
