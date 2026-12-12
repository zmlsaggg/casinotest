/** Alderney eGambling licensee page: dump the operator blocks and their URLs. */
import { writeFile } from "node:fs/promises";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const html = await (await fetch("https://www.gamblingcontrol.org/applications-guidance/egambling-licensees", { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) })).text();
// Wix sites render blocks; find the heading that introduces licensees and the anchor clusters after it.
const marker = html.search(/eGambling Licensees/i);
const slice = html.slice(marker, marker + 9000).replace(/\s+/g, " ");
const headings = [...html.matchAll(/<h[234][^>]*>([\s\S]{2,160}?)<\/h[234]>/gi)].map((m) => m[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 25);
const withCategory = [...html.matchAll(/\(([1-4](?:&[1-4])?)\)/g)].map((m) => m[0]).slice(0, 12);
const domainLinks = [...html.matchAll(/<a\b[^>]*href="(https?:\/\/(?:www\.)?[a-z0-9][a-z0-9.-]{3,60}\.[a-z]{2,10}[^"]*)"[^>]*>([\s\S]{0,60}?)<\/a>/gi)]
  .map((m) => ({ href: m[1], text: m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() }))
  .filter((link) => !/gamblingcontrol|wix\.com|wixstatic|parastorage|facebook|twitter|linkedin|instagram|youtube|google|cookie|w3\.org|sentry|jquery/i.test(link.href));
const out = { bytes: html.length, marker, headings, withCategory, domainLinks: domainLinks.slice(0, 40), slice: slice.slice(0, 4000) };
await writeFile("public/data/alderney-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), ...out }, null, 2));
console.log("headings:", headings.slice(0, 15));
console.log("domainLinks:", domainLinks.slice(0, 12).map((l) => `${l.text}→${l.href}`).join(" | "));
console.log("SLICE:", slice.slice(0, 1500));
