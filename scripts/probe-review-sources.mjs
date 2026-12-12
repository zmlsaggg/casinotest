/** Finds which review sources respond from CI egress and dumps the parseable structure. */
import { mkdir, writeFile } from "node:fs/promises";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const candidates = [
  ["casino.org", "https://www.casino.org/reviews/stake/"],
  ["casino.org-leovegas", "https://www.casino.org/reviews/leovegas/"],
  ["casinobonuses", "https://www.casinobonuses.com/casino/stake"],
  ["gamblingusa", "https://www.gambling.com/casino/reviews/stake"],
  ["casinochecking", "https://www.casinochecking.com/casinos/stake"],
  ["gamblersconnect", "https://gamblersconnect.com/casino/stake/"],
  ["thecasinowizard", "https://www.thecasinowizard.com/casino-reviews/stake/"],
  ["casino.us", "https://www.casino.us/reviews/stake/"],
  ["askgamblers-ua", "https://www.askgamblers.com/online-casinos/reviews/stake"],
  ["casino-guru-ru", "https://casino.guru/ru/online-kazino/stake"],
  ["trustpilot-api", "https://api.trustpilot.com/v1/business-units/find?name=stake.com"],
  ["scamadviser-api", "https://www.scamadviser.com/api/v1/website/stake.com"],
  ["casinoreviews-net", "https://www.casinoreviews.net/casino-review/stake/"],
  ["latestcasinobonuses", "https://www.latestcasinobonuses.com/casinos/stake/"]
];
const results = {};
await Promise.all(candidates.map(async ([name, url]) => {
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html,application/json" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
    const body = await response.text();
    const ld = [...body.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1]).join(" ");
    results[name] = {
      status: response.status,
      bytes: body.length,
      hasJsonLdRating: /aggregateRating/.test(ld),
      ratingJsonLd: (ld.match(/"ratingValue"\s*:\s*"?([\d.]+)/) ?? [])[1] ?? null,
      reviewCountJsonLd: (ld.match(/"reviewCount"\s*:\s*"?(\d+)/) ?? [])[1] ?? null,
      starPattern: (body.replace(/<[^>]+>/g, " ").match(/(\d(?:\.\d)?)\s*(?:\/\s*5|out of 5|stars?)/i) ?? [])[0] ?? null,
      complaintWords: [/withdraw/i, /complaint/i, /scam/i].filter((re) => re.test(body)).length,
      jsonApi: [...new Set([...body.matchAll(/["'](\/api\/[a-z0-9/_-]{3,60})["']/gi)].map((m) => m[1]))].slice(0, 5)
    };
  } catch (error) {
    results[name] = { error: String(error).slice(0, 100) };
  }
}));
await mkdir("public/data", { recursive: true });
await writeFile("public/data/review-source-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
for (const [name, value] of Object.entries(results).sort()) {
  console.log(name.padEnd(20), String(value.status ?? "-").padEnd(4), `ld=${value.hasJsonLdRating}`, `rating=${value.ratingJsonLd}`, `n=${value.reviewCountJsonLd}`, `star=${value.starPattern}`, value.error ?? "");
}
