/**
 * Fast forensic dump for a scanned domain: what does the page actually reveal?
 *
 * Runs inside the sync workflow so a user-reported domain can be inspected with
 * real datacenter egress instead of guessing. Output is committed to public/data
 * and is diagnostic only — it never feeds the verdict.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";

const DOMAINS = (process.env.PROBE_DOMAINS ?? "sneket.net")
  .split(",").map((value) => value.trim()).filter(Boolean);
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const strip = (html) => html
  .replace(/<script[\s\S]*?<\/script>/gi, " ")
  .replace(/<style[\s\S]*?<\/style>/gi, " ")
  .replace(/<[^>]+>/g, " ")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&")
  .replace(/\s+/g, " ");

async function probe(domain, registry) {
  const out = {};
  for (const [label, url] of [
    ["direct", `https://${domain}/`],
    ["www", `https://www.${domain}/`],
    ["reader", `https://r.jina.ai/https://${domain}/`]
  ]) {
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": UA, Accept: "*/*" },
        redirect: "follow",
        signal: AbortSignal.timeout(30_000)
      });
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
        regulators: ["curaçao", "curacao", "gaming authority", "malta", "mga", "kahnawake", "anjouan", "ukgc"]
          .filter((word) => new RegExp(word, "i").test(text)),
        brandMentions: ["stake", domain.split(".")[0]].map((word) => ({
          word,
          count: (text.match(new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi")) ?? []).length
        })),
        outboundBrands: ["stake.com", "stake.us", "stake.bet"].filter((value) => text.toLowerCase().includes(value)),
        sample: text.slice(0, 700)
      };
    } catch (error) {
      out[label] = { error: String(error).slice(0, 160) };
    }
  }
  const core = domain.split(".")[0];
  out.registry = {
    domainHits: (registry?.licences ?? [])
      .filter((licence) => (licence.domains ?? []).some((value) => value.includes(core)))
      .map((licence) => `${licence.regulator}:${licence.licensee}`)
      .slice(0, 5),
    nameHits: (registry?.licences ?? [])
      .filter((licence) => new RegExp(core, "i").test(licence.licensee) || (licence.tradingNames ?? []).some((name) => new RegExp(core, "i").test(name)))
      .map((licence) => `${licence.regulator}:${licence.licensee}`)
      .slice(0, 5),
    totalRecords: registry?.licences?.length ?? 0
  };
  return out;
}

let registry;
try { registry = JSON.parse(await readFile("public/data/registry.json", "utf8")); } catch { /* first run */ }

await mkdir("public/data", { recursive: true });
for (const domain of DOMAINS) {
  const result = await probe(domain, registry);
  await writeFile(
    `public/data/domain-probe-${domain.replace(/[^a-z0-9]/gi, "-")}.json`,
    JSON.stringify({ generatedAt: new Date().toISOString(), domain, ...result }, null, 2)
  );
  console.log(domain, "=>", JSON.stringify({
    direct: result.direct?.status,
    reader: result.reader?.status,
    textBytes: result.direct?.textBytes,
    title: result.direct?.title,
    registry: result.registry
  }).slice(0, 700));
}
