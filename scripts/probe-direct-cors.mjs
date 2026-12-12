/**
 * Which public sources a *browser* can actually read directly?
 *
 * Every check that cannot answer "yes" here needs either the optional relay or a
 * CI-collected snapshot. The probe sends the Origin header the real site uses and
 * records what comes back, so endpoint choices are made from evidence rather than
 * from memory.
 */
import { writeFile } from "node:fs/promises";

const ORIGIN = "https://zmlsaggg.github.io";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const targets = [
  ["doh-google", "https://dns.google/resolve?name=stake.com&type=SOA"],
  ["doh-cloudflare", "https://cloudflare-dns.com/dns-query?name=stake.com&type=SOA&ct=application/dns-json"],
  ["rdap-org", "https://rdap.org/domain/stake.com"],
  ["rdap-verisign", "https://rdap.verisign.com/com/v1/domain/stake.com"],
  ["crt-sh", "https://crt.sh/?q=stake.com&output=json"],
  ["tranco", "https://tranco-list.eu/api/ranks/domain/stake.com"],
  ["wayback", "https://archive.org/wayback/available?url=stake.com"],
  ["openphish", "https://openphish.com/feed.txt"],
  ["urlhaus", "https://urlhaus.abuse.ch/downloads/hostfile/"],
  ["casino-guru", "https://casino.guru/en/online-casinos/stake/"],
  ["trustpilot", "https://www.trustpilot.com/review/stake.com"],
  ["scamadviser", "https://www.scamadviser.com/check-website/stake.com"],
  ["bing-news", "https://www.bing.com/news/search?q=stake&format=rss"]
];

const results = {};
await Promise.all(targets.map(async ([name, url]) => {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(20_000),
      headers: { Origin: ORIGIN, Accept: "*/*", "User-Agent": UA }
    });
    const body = await response.text();
    results[name] = {
      status: response.status,
      ms: Date.now() - started,
      bytes: body.length,
      cors: response.headers.get("access-control-allow-origin"),
      browserOk: response.ok && ["*", ORIGIN].includes(response.headers.get("access-control-allow-origin") ?? ""),
      sample: body.replace(/\s+/g, " ").slice(0, 90)
    };
  } catch (error) {
    results[name] = { error: String(error).slice(0, 120), ms: Date.now() - started, browserOk: false };
  }
}));

await writeFile("public/data/direct-cors-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), origin: ORIGIN, results }, null, 2));
for (const [name, value] of Object.entries(results).sort()) {
  console.log(name.padEnd(16), String(value.status ?? "-").padEnd(4), `cors=${String(value.cors)}`.padEnd(46), String(value.ms).padEnd(7), value.browserOk ? "BROWSER-OK" : "needs relay");
}
