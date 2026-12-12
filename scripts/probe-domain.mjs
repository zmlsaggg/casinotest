/** Fast forensic dump for one domain: what does the page actually reveal? */
import { mkdir, writeFile } from "node:fs/promises";

const DOMAIN = process.env.PROBE_DOMAIN ?? "sneket.net";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const strip = (html) => html
  .replace(/<script[\s\S]*?<\/script>/gi, " ")
  .replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ");

const out = {};
for (const [label, url] of [
  ["direct", `https://${DOMAIN}/`],
  ["direct-www", `https://www.${DOMAIN}/`],
  ["jina", `https://r.jina.ai/https://${DOMAIN}/`]
]) {
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "*/*" }, redirect: "follow", signal: AbortSignal.timeout(30_000) });
    const body = await response.text();
    const text = strip(body);
    out[label] = {
      status: response.status,
      finalUrl: response.url,
      bytes: body.length,
      textBytes: text.length,
      title: (body.match(/<title[^>]*>([\s\S]{2,160}?)<\/title>/i) ?? [])[1]?.trim() ?? null,
      ogSiteName: (body.match(/property="og:site_name"\s+content="([^"]{2,80})"/i) ?? [])[1] ?? null,
      licenceNumbers: [...new Set([...text.matchAll(/\b(?:OGL|CGA)\/\d{4}\/\d{1,5}\/\d{3,4}\b/gi)].map((m) => m[0]))].slice(0, 5),
      regulatorWords: ["curaçao", "curacao", "gaming authority", "malta", "mga", "kahnawake", "anjouan"]
        .filter((word) => new RegExp(word, "i").test(text)),
      brandWords: ["stake", "sneket"].map((word) => ({ word, count: (text.match(new RegExp(word, "gi")) ?? []).length })),
      mentionsRegisteredDomains: ["stake.com", "stake.us", "stake.bet"].filter((d) => text.toLowerCase().includes(d)),
      sample: text.slice(0, 900)
    };
  } catch (error) {
    out[label] = { error: String(error).slice(0, 160) };
  }
}

// Registry view: is this domain or the sneket brand present anywhere?
try {
  const { readFile } = await import("node:fs/promises");
  const registry = JSON.parse(await readFile("public/data/registry.json", "utf8"));
  const byDomain = registry.licences.filter((l) => (l.domains ?? []).some((d) => d.includes(DOMAIN.split(".")[0])));
  const byName = registry.licences.filter((l) => /sneket/i.test(l.licensee) || (l.tradingNames ?? []).some((t) => /sneket/i.test(t)));
  out.registry = {
    domainHits: byDomain.map((l) => `${l.regulator}:${l.licensee}:${l.domains.filter((d) => d.includes("sneket"))}`).slice(0, 5),
    nameHits: byName.map((l) => `${l.regulator}:${l.licensee}`).slice(0, 5),
    total: registry.licences.length
  };
} catch (error) {
  out.registry = { error: String(error).slice(0, 120) };
}

await mkdir("public/data", { recursive: true });
await writeFile(`public/data/domain-probe-${DOMAIN.replace(/\./g, "-")}.json`, JSON.stringify({ generatedAt: new Date().toISOString(), domain: DOMAIN, ...out }, null, 2));
console.log(JSON.stringify(out, null, 1).slice(0, 4000));
