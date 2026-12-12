/**
 * What does r.jina.ai actually return for the sources we need?
 *
 * It is the only keyless proxy in the probe that answered with CORS headers and
 * real content, so the no-backend build depends on it for page text and reviews.
 * This probe records the shape (title line, JSON-LD presence, rating mentions) so
 * the parsers can be written against real output instead of guesses.
 */
import { writeFile } from "node:fs/promises";

const targets = {
  casinoPage: "https://stake.com/casino/games/sweet-bonanza",
  trustpilot: "https://www.trustpilot.com/review/stake.com",
  casinoGuru: "https://casino.guru/en/online-casinos/stake/",
  scamadviser: "https://www.scamadviser.com/check-website/stake.com",
  slotClone: "https://hotskins31.ai/"
};

const results = {};
for (const [name, url] of Object.entries(targets)) {
  const started = Date.now();
  try {
    // The reader accepts a few options as headers; plain text keeps parsing simple.
    const response = await fetch(`https://r.jina.ai/${url}`, {
      redirect: "follow",
      signal: AbortSignal.timeout(30_000),
      headers: {
        Origin: "https://zmlsaggg.github.io",
        Accept: "text/plain",
        "X-Return-Format": "markdown"
      }
    });
    const body = await response.text();
    results[name] = {
      status: response.status,
      ms: Date.now() - started,
      bytes: body.length,
      cors: response.headers.get("access-control-allow-origin"),
      title: (body.match(/^Title:\s*(.+)$/m) ?? [])[1]?.slice(0, 120),
      hasRating: /(?:\d+(?:[.,]\d+)?\s*(?:\/\s*(?:5|10)|out of (?:5|10))|trustscore|rating)/i.test(body),
      ratingSamples: [...body.matchAll(/(\d+(?:[.,]\d+)?)\s*(?:\/\s*(?:5|10)|out of (?:5|10))/gi)].slice(0, 6).map((match) => match[0]),
      hasJsonLd: /aggregateRating|application\/ld\+json/i.test(body),
      mentionsLicence: /licen[cs]e|licen[cs]ed|curacao|curaçao|mga|ukgc/i.test(body),
      firstLines: body.split("\n").filter(Boolean).slice(0, 6).map((line) => line.slice(0, 100))
    };
  } catch (error) {
    results[name] = { error: String(error).slice(0, 120), ms: Date.now() - started };
  }
}

await writeFile("public/data/jina-probe.json", JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
for (const [name, value] of Object.entries(results)) {
  console.log(`\n=== ${name} — ${value.status ?? "err"} ${value.bytes ?? 0}b ${value.ms}ms cors=${value.cors}`);
  if (value.title) console.log(`    title: ${value.title}`);
  if (value.ratingSamples?.length) console.log(`    ratings: ${value.ratingSamples.join(" | ")}`);
  if (value.firstLines) console.log(`    text: ${value.firstLines.slice(0, 3).join(" / ")}`);
}
