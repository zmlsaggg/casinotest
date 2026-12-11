export interface PageMetadata {
  operatorName?: string;
  legalEntity?: string;
  licenseNumber?: string;
  gameTitle?: string;
  providerName?: string;
  pageTitle?: string;
  method: "direct-html" | "reader" | "unavailable";
  notes: string[];
}

const MAX_HTML_CHARS = 1_500_000;
const clean = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const result = value.replace(/\s+/g, " ").trim();
  return result.length >= 2 && result.length <= 160 ? result : undefined;
};

function collectJsonLd(value: unknown, output: Record<string, unknown>[]): void {
  if (Array.isArray(value)) { value.forEach((item) => collectJsonLd(item, output)); return; }
  if (!value || typeof value !== "object") return;
  const item = value as Record<string, unknown>;
  output.push(item);
  if (item["@graph"]) collectJsonLd(item["@graph"], output);
  if (item.itemListElement) collectJsonLd(item.itemListElement, output);
}

function getName(value: unknown): string | undefined {
  if (typeof value === "string") return clean(value);
  if (value && typeof value === "object") return clean((value as Record<string, unknown>).name);
  return undefined;
}

function pageLicenseNumber(text: string): string | undefined {
  const match = text.match(/\b(?:licen[cs]e(?:\s+(?:number|no\.?))?|licen[cs]e\s*#)\s*[:#]?\s*([A-Z0-9][A-Z0-9/-]{3,30})/i);
  return clean(match?.[1]);
}

async function readTextLimited(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return (await response.text()).slice(0, maxBytes);
  const decoder = new TextDecoder();
  let output = "";
  let total = 0;
  try {
    while (total < maxBytes) {
      const part = await reader.read();
      if (part.done) break;
      const chunk = part.value.subarray(0, maxBytes - total);
      total += chunk.byteLength;
      output += decoder.decode(chunk, { stream: true });
      if (total >= maxBytes) { await reader.cancel(); break; }
    }
  } finally { reader.releaseLock(); }
  return output + decoder.decode();
}
function extractHtml(html: string, hostname: string): Omit<PageMetadata, "method" | "notes"> {
  const doc = new DOMParser().parseFromString(html.slice(0, MAX_HTML_CHARS), "text/html");
  const meta = (selector: string) => clean(doc.querySelector<HTMLMetaElement>(selector)?.content);
  const title = clean(doc.title);
  const siteName = meta('meta[property="og:site_name"]') ?? meta('meta[name="application-name"]');
  const description = meta('meta[name="description"]') ?? meta('meta[property="og:description"]');
  const structured: Record<string, unknown>[] = [];
  doc.querySelectorAll('script[type="application/ld+json"]').forEach((script) => {
    try { collectJsonLd(JSON.parse(script.textContent ?? ""), structured); } catch { /* malformed publisher JSON-LD */ }
  });
  const typed = (pattern: RegExp) => structured.find((item) => {
    const types = Array.isArray(item["@type"]) ? item["@type"].join(" ") : String(item["@type"] ?? "");
    return pattern.test(types);
  });
  const organization = typed(/Organization|Corporation|Brand|Casino/i);
  const game = typed(/VideoGame|Game|SoftwareApplication|Product/i);
  const legalEntity = getName(organization);
  const hostBrand = hostname.replace(/^www\./i, "").split(".")[0].replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
  const operatorName = siteName ?? legalEntity ?? clean(hostBrand);
  const pageText = (title ?? "") + " " + (description ?? "") + " " + (doc.body?.innerText?.slice(0, 12000) ?? "");
  const providerMatch = pageText.match(/(?:powered by|game provider|provider)[:\s-]{1,12}([A-Z][A-Za-z0-9 &'’.-]{2,45})/i);
  const providerHints: Array<[string, string]> = [
    ["pragmaticplay", "Pragmatic Play"], ["evolution", "Evolution"], ["playngo", "Playngo"],
    ["hacksawgaming", "Hacksaw Gaming"], ["relaxgaming", "Relax Gaming"], ["netent", "NetEnt"],
    ["microgaming", "Microgaming"], ["nolimitcity", "Nolimit City"], ["yggdrasil", "Yggdrasil"],
    ["quickspin", "Quickspin"], ["redtiger", "Red Tiger"], ["bgaming", "BGaming"], ["spribe", "Spribe"]
  ];
  const resourceUrls = Array.from(doc.querySelectorAll<HTMLScriptElement | HTMLIFrameElement>("script[src], iframe[src]")).map((node) => node.src);
  const providerResource = resourceUrls.find((src) => providerHints.some(([key]) => src.toLowerCase().includes(key)));
  const providerFromResource = providerResource ? providerHints.find(([key]) => providerResource.toLowerCase().includes(key))?.[1] : undefined;
  const providerHints: Array<[string, string]> = [
    ["pragmaticplay", "Pragmatic Play"], ["evolution", "Evolution"], ["playngo", "Playngo"],
    ["hacksawgaming", "Hacksaw Gaming"], ["relaxgaming", "Relax Gaming"], ["netent", "NetEnt"],
    ["microgaming", "Microgaming"], ["nolimitcity", "Nolimit City"], ["yggdrasil", "Yggdrasil"],
    ["quickspin", "Quickspin"], ["redtiger", "Red Tiger"], ["bgaming", "BGaming"], ["spribe", "Spribe"]
  ];
  const resourceUrls = Array.from(doc.querySelectorAll<HTMLScriptElement | HTMLIFrameElement>("script[src], iframe[src]")).map((node) => node.src);
  const providerResource = resourceUrls.find((src) => providerHints.some(([key]) => src.toLowerCase().includes(key)));
  const providerFromResource = providerResource ? providerHints.find(([key]) => providerResource.toLowerCase().includes(key))?.[1] : undefined;
  return {
    operatorName: operatorName && !/^(home|welcome|online casino|casino)$/i.test(operatorName) ? operatorName : undefined,
    pageTitle: title,
    legalEntity,
    licenseNumber: pageLicenseNumber(pageText),
    gameTitle: getName(game) ?? meta('meta[property="og:title"]'),
    providerName: getName(game?.provider) ?? getName(game?.manufacturer) ?? getName(game?.creator) ?? clean(providerMatch?.[1]) ?? providerFromResource ?? providerFromResource
  };
}

function extractReaderText(text: string): Omit<PageMetadata, "method" | "notes"> {
  const lines = text.split(/\r?
/).map((line) => line.replace(/^#+\s*/, "").replace(/\*\*/g, "").trim()).filter(Boolean);
  const pageTitle = clean(lines[0]);
  const operatorLine = lines.find((line) => /casino|gaming|entertainment|betting/i.test(line) && line.length <= 100);
  const gameLine = lines.find((line) => /slot|megaways|jackpot|roulette|blackjack/i.test(line) && line.length <= 100);
  const provider = text.match(/(?:powered by|game provider|provider)[:\s-]{1,12}([A-Z][A-Za-z0-9 &'’.-]{2,45})/i)?.[1];
  return {
    pageTitle,
    operatorName: operatorLine ? clean(operatorLine) : undefined,
    legalEntity: undefined,
    licenseNumber: pageLicenseNumber(text),
    gameTitle: gameLine ? clean(gameLine) : undefined,
    providerName: clean(provider)
  };
}

function isPublicHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host.includes(".") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
  if (host.includes(":")) {
    return !(host === "::" || host === "::1" || host.startsWith("fc") || host.startsWith("fd") ||
      host.startsWith("fe8") || host.startsWith("fe9") || host.startsWith("fea") || host.startsWith("feb") ||
      host.startsWith("::ffff:127.") || host.startsWith("::ffff:10.") || host.startsWith("::ffff:192.168."));
  }
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    const octets = host.split(".").map(Number);
    if (octets.some((part) => part > 255)) return false;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)) return false;
  }
  return true;
}

/** Publisher metadata is a claim, never proof of licensing. */
export async function inspectPageMetadata(rawUrl: string, signal?: AbortSignal): Promise<PageMetadata> {
  let url: URL;
  try { url = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : "https://" + rawUrl); }
  catch { return { method: "unavailable", notes: ["The URL could not be parsed."] }; }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || !isPublicHostname(url.hostname)) {
    return { method: "unavailable", notes: ["Only public HTTP(S) website URLs without embedded credentials can be inspected. Local, private-network and single-label hosts are blocked."] };
  }
  try {
    const response = await fetch(url.toString(), { signal: signal ?? AbortSignal.timeout(9000), headers: { Accept: "text/html" } });
    if (!response.ok) throw new Error("The website returned HTTP " + response.status + ".");
    if (!(response.headers.get("content-type") ?? "").includes("text/html")) throw new Error("The URL did not return an HTML page.");
    const extracted = extractHtml(await readTextLimited(response, MAX_HTML_CHARS), url.hostname);
    if (extracted.operatorName || extracted.legalEntity || extracted.licenseNumber || extracted.gameTitle || extracted.providerName) {
      return { ...extracted, method: "direct-html", notes: ["Extracted from page metadata/JSON-LD. Publisher-supplied values are unverified claims."] };
    }
    throw new Error("The page exposed no useful structured casino or game metadata.");
  } catch (directError) {
    try {
      const response = await fetch("https://r.jina.ai/" + url.toString(), { signal: signal ?? AbortSignal.timeout(12000), headers: { Accept: "text/plain" } });
      if (!response.ok) throw new Error("Reader returned HTTP " + response.status + ".");
      const extracted = extractReaderText(await readTextLimited(response, 500_000));
      extracted.operatorName ??= clean(url.hostname.replace(/^www\./i, "").split(".")[0].replace(/[-_]+/g, " "));
      if (extracted.operatorName || extracted.legalEntity || extracted.licenseNumber || extracted.gameTitle || extracted.providerName || extracted.pageTitle) {
        return { ...extracted, method: "reader", notes: ["Extracted through Jina Reader because direct page access was blocked or incomplete. The submitted URL is sent to this third-party service; extracted text is not regulator evidence."] };
      }
      throw new Error("No useful metadata was found in the readable page text.");
    } catch (readerError) {
      return { method: "unavailable", notes: [
        "Automatic page inspection failed: " + (readerError instanceof Error ? readerError.message : String(readerError)),
        "Direct access: " + (directError instanceof Error ? directError.message : String(directError))
      ] };
    }
  }
}
