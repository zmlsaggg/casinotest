import { fetchText } from "../lib/http.mjs";
import { anchors, stripTags } from "../lib/html.mjs";

const SOURCE = "https://www.mga.org.mt/player-hub/unauthorised-urls/";

/** MGA publishes notices of websites falsely claiming an MGA licence. */
export async function syncMgaUnauthorised() {
  const html = await fetchText(SOURCE, { timeout: 45_000 });
  const text = stripTags(html);
  const lines = text.split("\n").map((line) => line.trim()).filter(Boolean);
  const warnings = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/^https?:\/\//i.test(line)) continue;
    let host;
    try { host = new URL(line).hostname.toLowerCase().replace(/^www\./, ""); } catch { continue; }
    if (!host.includes(".")) continue;
    let date;
    for (let j = i + 1; j < Math.min(i + 4, lines.length); j++) {
      const match = lines[j].match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
      if (match) { date = `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`; break; }
    }
    warnings.push({
      domain: host,
      regulator: "MGA",
      regulatorName: "Malta Gaming Authority",
      reason: `The Malta Gaming Authority states it has no connection with ${host} and that any reference to an MGA licence on it is false and misleading${date ? ` (notice dated ${date})` : ""}.`,
      sourceUrl: SOURCE,
      date
    });
  }
  const unique = [...new Map(warnings.map((warning) => [warning.domain, warning])).values()];
  if (!unique.length) throw new Error("MGA unauthorised-URL page produced zero domains");
  const noticeLinks = anchors(html, SOURCE).length;
  return {
    warnings: unique,
    info: {
      code: "MGA",
      name: "Malta Gaming Authority",
      jurisdiction: "MT",
      coverage: "Official MGA notices of unauthorised websites falsely claiming a Maltese licence. The MGA licensee register itself is published through an interactive portal; use the direct links in the app for entity-level checks.",
      sourceUrl: SOURCE,
      licenceCount: 0,
      status: "partial",
      note: `Warning list links scanned: ${noticeLinks}.`
    }
  };
}
