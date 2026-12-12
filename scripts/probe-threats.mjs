/** Does a keyless CORS-enabled threat feed work for a browser caller? */
import { mkdir, writeFile } from "node:fs/promises";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";
const feeds = [
  ["urlhaus-hostfile", "https://urlhaus.abuse.ch/downloads/hostfile/"],
  ["urlhaus-text", "https://urlhaus.abuse.ch/downloads/text/"],
  ["openphish", "https://openphish.com/feed.txt"],
  ["phishtank-openphish-txt", "https://raw.githubusercontent.com/openphish/public_feed/refs/heads/main/feed.txt"]
];
const results = {};
for (const [name, url] of feeds) {
  try {
    const started = Date.now();
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "text/plain", Origin: "https://zmlsaggg.github.io" }, redirect: "follow", signal: AbortSignal.timeout(20_000) });
    const body = await response.text();
    results[name] = {
      status: response.status,
      ms: Date.now() - started,
      bytes: body.length,
      cors: response.headers.get("access-control-allow-origin"),
      lines: body.split("\n").length,
      sample: body.split("\n").slice(0, 3).join(" | ").slice(0, 160)
    };
  } catch (error) {
    results[name] = { error: String(error).slice(0, 120) };
  }
}
await mkdir("public/data", { recursive: true });
await writeFile("public/data/threat-feed-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
for (const [name, value] of Object.entries(results)) {
  console.log(name.padEnd(24), String(value.status ?? "-").padEnd(4), `cors=${String(value.cors)}`.padEnd(28), `${value.bytes ?? 0}B`.padEnd(9), value.error ?? "");
}
