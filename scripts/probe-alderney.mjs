/** Alderney licensee page: how are companies and their URLs grouped? */
import { writeFile } from "node:fs/promises";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const html = await (await fetch("https://www.gamblingcontrol.org/applications-guidance/egambling-licensees", { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) })).text();
const firstLink = html.search(/platinumplaycasino/i);
const window = html.slice(Math.max(0, firstLink - 3000), firstLink + 1500).replace(/\s+/g, " ");
// Look for the company-name markup that precedes each URL cluster.
const companyPatterns = {
  h2: [...html.matchAll(/<h2[^>]*>([\s\S]{2,140}?)<\/h2>/gi)].map((m) => m[1].replace(/<[^>]+>/g, " ").trim()).slice(0, 20),
  h3: [...html.matchAll(/<h3[^>]*>([\s\S]{2,140}?)<\/h3>/gi)].map((m) => m[1].replace(/<[^>]+>/g, " ").trim()).slice(0, 20),
  strong: [...html.matchAll(/<(?:strong|b)[^>]*>([\s\S]{2,140}?)<\/(?:strong|b)>/gi)].map((m) => m[1].replace(/<[^>]+>/g, " ").trim()).filter((t) => /limited|ltd|inc|nv|plc|group/i.test(t)).slice(0, 20),
  styled: [...html.matchAll(/<p[^>]*class="[^"]*(?:title|name|heading)[^"]*"[^>]*>([\s\S]{2,140}?)<\/p>/gi)].map((m) => m[1].replace(/<[^>]+>/g, " ").trim()).slice(0, 20)
};
const out = { bytes: html.length, companyPatterns, window: window.slice(0, 4200) };
await writeFile("public/data/alderney-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), ...out }, null, 2));
console.log("h2:", companyPatterns.h2.slice(0, 8));
console.log("h3:", companyPatterns.h3.slice(0, 15));
console.log("strong:", companyPatterns.strong.slice(0, 15));
console.log("styled:", companyPatterns.styled.slice(0, 10));
console.log("WINDOW:", window.slice(0, 2500));
