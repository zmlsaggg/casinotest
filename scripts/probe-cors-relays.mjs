/** Which read-only CORS relays can actually fetch review pages from a browser? */
import { mkdir, writeFile } from "node:fs/promises";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const target = "https://www.casino.org/reviews/stake/";
const relays = [
  ["allorigins-raw", `https://api.allorigins.win/raw?url=${encodeURIComponent(target)}`],
  ["allorigins-get", `https://api.allorigins.win/get?url=${encodeURIComponent(target)}`],
  ["corsproxy", `https://corsproxy.io/?${encodeURIComponent(target)}`],
  ["codetabs", `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(target)}`],
  ["thingproxy", `https://thingproxy.freeboard.io/fetch/${target}`],
  ["jina", `https://r.jina.ai/${target}`],
  ["cors-anywhere", `https://cors-anywhere.herokuapp.com/${target}`],
  ["whateverorigin", `https://www.whateverorigin.org/get?url=${encodeURIComponent(target)}`]
];
const results = {};
await Promise.all(relays.map(async ([name, url]) => {
  const started = Date.now();
  try {
    const response = await fetch(url, { headers: { "User-Agent": UA, Accept: "*/*" }, redirect: "follow", signal: AbortSignal.timeout(25_000) });
    const body = await response.text();
    results[name] = {
      status: response.status,
      ms: Date.now() - started,
      bytes: body.length,
      cors: response.headers.get("access-control-allow-origin"),
      usable: response.ok && body.length > 20_000 && /casino/i.test(body),
      sample: body.replace(/\s+/g, " ").slice(0, 140)
    };
  } catch (error) {
    results[name] = { error: String(error).slice(0, 120), ms: Date.now() - started };
  }
}));
await mkdir("public/data", { recursive: true });
await writeFile("public/data/cors-relay-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), target, results }, null, 2));
for (const [name, value] of Object.entries(results).sort()) {
  console.log(name.padEnd(18), String(value.status ?? "-").padEnd(4), `cors=${String(value.cors)}`.padEnd(12), `${value.ms}ms`.padEnd(8), value.usable ? "USABLE" : "", value.error ?? "");
}
