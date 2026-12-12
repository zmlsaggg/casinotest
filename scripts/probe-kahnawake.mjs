/** Which column of the Kahnawake permit table carries domains? */
import { writeFile } from "node:fs/promises";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const html = await (await fetch("https://gamingcommission.ca/interactive-gaming/permit-holders/", { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(30_000) })).text();
const tables = [...html.matchAll(/<table\b[\s\S]*?<\/table>/gi)].map((match) => match[0]);
const rows = [...(tables[1] ?? "")?.matchAll(/<tr\b[\s\S]*?<\/tr>/gi) ?? []].map((match) => match[0]);
const withDomain = rows.find((row) => /b7casino\.com|brunocasino\.com|nomaspin/.test(row)) ?? "";
const cells = [...withDomain.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((match) => match[1].replace(/\s+/g, " ").slice(0, 200));
const out = { rows: rows.length, sampleWithDomain: withDomain.replace(/\s+/g, " ").slice(0, 1200), cells, headings: tables.map((table) => [...table.matchAll(/<th\b[^>]*>([\s\S]{0,120}?)<\/th>/gi)].map((match) => match[1].replace(/<[^>]+>/g, " ").trim())) };
await writeFile("/tmp/kahnawake.json", JSON.stringify(out, null, 2));
await writeFile("public/data/kahnawake-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), ...out }, null, 2));
console.log("rows", out.rows, "headings", JSON.stringify(out.headings));
console.log("cells:", JSON.stringify(cells));
console.log("sample:", out.sampleWithDomain.slice(0, 900));
