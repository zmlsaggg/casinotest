/** Which public casino catalogues exist, are reachable, and allow crawling? */
import { mkdir, writeFile } from "node:fs/promises";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const sites = [
  ["casino.ru", "https://casino.ru/"],
  ["casino.ru-robots", "https://casino.ru/robots.txt"],
  ["vse-kazino", "https://vse-kazino.com/"],
  ["kazino-online", "https://kazino-online.ru/"],
  ["casinoz", "https://casinoz.club/"],
  ["casinoz-robots", "https://casinoz.club/robots.txt"],
  ["gambling.com", "https://www.gambling.com/"],
  ["askgamblers-home", "https://www.askgamblers.com/"]
];
const results = {};
for (const [name, url] of sites) {
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "*/*" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
    const body = await response.text();
    const isRobots = url.endsWith("robots.txt");
    results[name] = {
      status: response.status,
      bytes: body.length,
      title: (body.match(/<title[^>]*>([\s\S]{2,120}?)<\/title>/i) ?? [])[1]?.trim() ?? null,
      casinoLinks: isRobots ? null : [...new Set([...body.matchAll(/href="[^"]*?\/?(?:casino|kazino)[^"]*?\/([a-z0-9-]{3,30})\//gi)].map((m) => m[1]))].slice(0, 12),
      linkCount: isRobots ? null : (body.match(/href="[^"]*casino[^"]*"/gi) ?? []).length,
      disallow: isRobots ? body.split("\n").filter((line) => /disallow|user-agent:\s*\*/i.test(line)).slice(0, 12) : null
    };
  } catch (error) {
    results[name] = { error: String(error).slice(0, 110) };
  }
}
await mkdir("public/data", { recursive: true });
await writeFile("public/data/catalog-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
for (const [name, value] of Object.entries(results)) {
  console.log(name.padEnd(20), String(value.status ?? "-").padEnd(4), `${value.bytes ?? 0}B`.padEnd(9), (value.title ?? "").slice(0, 40).padEnd(42), value.error ?? "");
  if (value.disallow?.length) console.log("   robots:", value.disallow.join(" ").slice(0, 160));
  if (value.casinoLinks?.length) console.log("   links:", value.casinoLinks.join(", ").slice(0, 160));
}
