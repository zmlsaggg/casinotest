/** Dumps casino.org page structure: ratings, review counts, complaint text, slug format. */
import { mkdir, writeFile } from "node:fs/promises";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const results = {};
for (const [name, url] of [
  ["stake", "https://www.casino.org/reviews/stake/"],
  ["bet365", "https://www.casino.org/reviews/bet365/"],
  ["roobet", "https://www.casino.org/reviews/roobet/"],
  ["casumo", "https://www.casino.org/online-casinos/casumo/"]
]) {
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/html" }, redirect: "follow", signal: AbortSignal.timeout(25_000) });
    const html = await response.text();
    const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
    const ratings = [...text.matchAll(/(\d(?:\.\d)?)\s*(?:out of 5|\/\s*5)/gi)].map((m) => m[0]).slice(0, 4);
    const reviewCounts = [...text.matchAll(/([\d,]{1,7})\s+(?:user\s+)?reviews?/gi)].map((m) => m[1]).slice(0, 4);
    const themes = ["withdraw", "payout", "complaint", "scam", "confiscat", "not paid"].filter((word) => new RegExp(word, "i").test(text));
    const complaintContext = text.search(/complaint|withdraw|payout/i);
    results[name] = {
      url, status: response.status, bytes: html.length, ratings, reviewCounts, themes,
      ratingCount: (text.match(/([\d,]{1,7})\s+ratings?/i) ?? [])[1] ?? null,
      starWidget: (html.match(/data-(?:rating|score|stars)="[^"]{0,12}"/g) ?? []).slice(0, 5),
      complaintSample: complaintContext > 0 ? text.slice(Math.max(0, complaintContext - 180), complaintContext + 380) : null,
      slugLinks: [...new Set([...html.matchAll(/\/reviews\/([a-z0-9-]{2,30})\//gi)].map((m) => m[1]))].slice(0, 6)
    };
  } catch (error) {
    results[name] = { error: String(error).slice(0, 100) };
  }
}
await mkdir("public/data", { recursive: true });
await writeFile("public/data/casinoorg-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
for (const [name, value] of Object.entries(results)) {
  console.log("\n==", name, value.status ?? value.error);
  console.log("ratings:", JSON.stringify(value.ratings), "counts:", JSON.stringify(value.reviewCounts), "ratingCount:", value.ratingCount);
  console.log("themes:", JSON.stringify(value.themes), "widgets:", JSON.stringify(value.starWidget));
  console.log("sample:", String(value.complaintSample).slice(0, 300));
}
