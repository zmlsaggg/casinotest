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

// --- round 2: find the JSON API behind the Angular licensee register --------
{
  const { readFile, writeFile } = await import("node:fs/promises");
  const probe = JSON.parse(await readFile("public/data/mga-probe.json", "utf8"));
  probe.api = {};
  for (const base of ["https://mgalicenseeregister.mga.org.mt", "https://mgaurlchecker.mga.org.mt"]) {
    try {
      const html = await (await fetch(base, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(25_000) })).text();
      const mains = [...html.matchAll(/src="([^"]*main[^"]*\.js)"/gi)].map((match) => new URL(match[1], base).toString());
      const inlineUrls = [...new Set([...html.matchAll(/["'](https?:\/\/[^"']{6,140})["']/g)].map((match) => match[1]))].slice(0, 10);
      probe.api[base] = { bytes: html.length, mains, inlineUrls, hits: [] };
      for (const main of mains.slice(0, 3)) {
        const js = await (await fetch(main, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) })).text();
        const endpoints = [...new Set([...js.matchAll(/["'`](https?:\/\/[^"'`]{6,160}|https?:\/\/localhost:\d+[^"'`]*|\/[a-z0-9/_-]*(?:api|licensee|search|register)[a-z0-9/_-]*)["'`]/gi)].map((match) => match[1]))];
        probe.api[base].hits.push({ main, bytes: js.length, endpoints: endpoints.slice(0, 40) });
      }
    } catch (error) {
      probe.api[base] = { error: String(error?.cause?.code ?? error).slice(0, 90) };
    }
  }
  await writeFile("public/data/mga-probe.json", JSON.stringify(probe, null, 2));
  for (const [base, value] of Object.entries(probe.api)) {
    console.log("API", base, value.error ?? `${value.bytes}B`, "mains", value.mains?.length ?? 0);
    for (const hit of value.hits ?? []) console.log("   endpoints:", (hit.endpoints ?? []).filter((endpoint) => /api|licensee|search/i.test(endpoint)).join(" ").slice(0, 500));
  }
}

// --- round 3: pull candidate API paths out of the Angular bundle ------------
{
  const { readFile, writeFile } = await import("node:fs/promises");
  const probe = JSON.parse(await readFile("public/data/mga-probe.json", "utf8"));
  probe.round3 = {};
  for (const [base, value] of Object.entries(probe.api ?? {})) {
    const main = value.mains?.[0];
    if (!main) continue;
    try {
      const js = await (await fetch(main, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) })).text();
      const strings = [...new Set([...js.matchAll(/["'`](\/(?!\/)[a-z0-9][a-z0-9/_.-]{2,90})["'`]/gi)].map((m) => m[1]))];
      const apiLike = strings.filter((s) => /api|licensee|search|url|domain|regist|list/i.test(s)).slice(0, 60);
      const urlLike = [...new Set([...js.matchAll(/(?:https?:\/\/|\.)\/?[a-z0-9.-]*mga\.org\.mt[^"'`\s]{0,80}/gi)].map((m) => m[0]))].slice(0, 20);
      probe.round3[base] = { apiLike, urlLike };
      // Try the most plausible endpoints.
      const tries = apiLike.filter((s) => /^\/api/.test(s)).slice(0, 8);
      probe.round3[base].responses = {};
      for (const path of tries) {
        try {
          const response = await fetch(new URL(path, base), { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
          const body = await response.text();
          probe.round3[base].responses[path] = { status: response.status, bytes: body.length, sample: body.slice(0, 260).replace(/\s+/g, " ") };
        } catch (error) {
          probe.round3[base].responses[path] = { error: String(error?.cause?.code ?? error).slice(0, 60) };
        }
      }
    } catch (error) {
      probe.round3[base] = { error: String(error?.cause?.code ?? error).slice(0, 90) };
    }
  }
  await writeFile("public/data/mga-probe.json", JSON.stringify(probe, null, 2));
  for (const [base, value] of Object.entries(probe.round3)) {
    console.log("R3", base, "apiLike:", (value.apiLike ?? []).join(" ").slice(0, 600));
    for (const [path, response] of Object.entries(value.responses ?? {})) console.log("   ", path, response.status ?? response.error, response.bytes ?? "", (response.sample ?? "").slice(0, 140));
  }
}
