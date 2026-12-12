/**
 * Reads the submitted page. Three sources, tried in order of reliability:
 *
 *  1. HTML already fetched by the relay (no CORS, full headers, follows redirects);
 *  2. a direct browser fetch, for sites that send `Access-Control-Allow-Origin`;
 *  3. the public read-only text reader, for client-rendered shells.
 *
 * Publisher text is never treated as proof — it is only used to find claims
 * (licence number, regulator, legal entity) that are then checked against registers.
 */
import { normalizeHost } from "./registry";
import type { PagePublisherData } from "./checks";

export interface PageRead {
  data: PagePublisherData;
  title?: string;
  text?: string;
  licenceNumber?: string;
  legalEntity?: string;
  operatorName?: string;
  gameTitle?: string;
  providerName?: string;
}

const MAX_BYTES = 700_000;

const REGULATOR_PATTERNS: Array<{ pattern: RegExp; regulator: string; code: string }> = [
  {
    pattern: /cura[cç]?ao gaming|cura[cç]?ao\s+(?:licen|gaming|authorit)|antillephone|gaming\s+cura[cç]?ao|\bcga\b/i,
    regulator: "Curaçao Gaming Authority",
    code: "CGA"
  },
  { pattern: /malta gaming authority|\bmga\b|mga\/b2c/i, regulator: "Malta Gaming Authority", code: "MGA" },
  { pattern: /uk gambling commission|gambling commission|\bukgc\b/i, regulator: "UK Gambling Commission", code: "UKGC" },
  { pattern: /spelinspektionen|spelinspektion/i, regulator: "Spelinspektionen", code: "SE" },
  { pattern: /kansspelautoriteit|\bksa\b/i, regulator: "Kansspelautoriteit", code: "KSA" },
  { pattern: /gemeinsame glücksspielbehörde|\bggl\b|glüstv/i, regulator: "GGL", code: "GGL" },
  { pattern: /gibraltar licensing authority|gibraltar/i, regulator: "Gibraltar Licensing Authority", code: "GI" },
  { pattern: /isle of man|gambling supervision commission/i, regulator: "Isle of Man GSC", code: "IOM" },
  { pattern: /anjouan|comoros/i, regulator: "Anjouan", code: "ANJ" },
  { pattern: /kahnawà:ke|kahnawake/i, regulator: "Kahnawà:ke Gaming Commission", code: "KGC" },
  { pattern: /gambling regulatory authority of ireland|\bgrai\b/i, regulator: "GRAI", code: "GRAI" },
  { pattern: /spillemyndigheden/i, regulator: "Spillemyndigheden", code: "DK" },
  { pattern: /dirección general de ordenación del juego|\bdgoj\b/i, regulator: "DGOJ", code: "ES" },
  { pattern: /autorità|adm\b|amministrazione autonoma/i, regulator: "ADM", code: "IT" }
];

const TRUST_BADGE_HINTS = [
  "ecogra", "gli", "bmm testlabs", "itech labs", "quinel", "gaming laboratories",
  "18+", "begambleaware", "gamcare", "gamstop", "spelpaus", "spelinspektionen",
  "responsible gambling", "ibas", "trustpilot", "dmca", "pci dss", "iso 27001"
];

const ENTITY_PATTERN = /([A-Z][A-Za-z0-9&.'’\-]+(?:\s+[A-Z0-9][A-Za-z0-9&.'’\-]+){0,5}\s+(?:N\.?V\.?|B\.?V\.?|Ltd\.?|Limited|PLC|p\.l\.c\.?|GmbH|S\.?A\.?|S\.?R\.?L\.?|AB|Oy|A\/S|OÜ|LLC|Inc\.?|Corp\.?|S\.L\.?|Kft\.?))/g;
const LICENCE_NUMBER_PATTERN = /(?:licen[cs]e|licence|vergunning|tillstånd|authori[sz]ation)\s*(?:number|no\.?|#|nr\.?)?\s*[:#]?\s*([A-Z0-9][A-Z0-9/.\-]{4,34})/i;

function collectLicenceMentions(text: string) {
  const mentions: PagePublisherData["licenceMentions"] = [];
  for (const entry of REGULATOR_PATTERNS) {
    if (!entry.pattern.test(text)) continue;
    const context = text.replace(/\s+/g, " ");
    const year = Number((context.match(/\b(20\d{2})\b/) ?? [])[1] ?? new Date().getFullYear());
    mentions.push({ regulator: entry.regulator, code: entry.code, year });
  }
  return mentions;
}

function extractTitle(html: string): string | undefined {
  const match = html.match(/<title[^>]*>([\s\S]{1,300}?)<\/title>/i);
  return match ? decode(match[1]).replace(/\s+/g, " ").trim() : undefined;
}

function decode(value: string) {
  return value
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&nbsp;/g, " ")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)));
}

function visibleText(html: string): string {
  return decode(
    html
      .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
      .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " ")
  ).replace(/\s+/g, " ").trim();
}

function analyse(text: string, html: string | undefined, method: "direct" | "reader", detail?: string, bytes?: number): PageRead {
  // Reader output starts with metadata lines ("Title: ...", "URL Source: ..."),
  // so the first non-empty line is not the title — the label has to be stripped,
  // otherwise the brand becomes "Title: Stake: ..." and never matches the domain.
  const firstLine = text.split("\n").find((line) => line.trim());
  const title = html
    ? extractTitle(html)
    : firstLine?.replace(/^Title:\s*/i, "").trim().slice(0, 200) || firstLine?.slice(0, 200);
  const copyrightYears = [...text.matchAll(/(?:©|&copy;|copyright)\s*(?:[^\d]{0,20})((?:19|20)\d{2})/gi)].map((match) => Number(match[1]));
  const licenceMentions = collectLicenceMentions(text);
  const legalEntity = [...text.matchAll(ENTITY_PATTERN)].map((match) => match[1].trim())[0];
  const licenceMatch = text.match(LICENCE_NUMBER_PATTERN);
  const licenceNumber = licenceMatch?.[1]?.replace(/[.,;:]+$/, "");
  const brandHints = TRUST_BADGE_HINTS.filter((hint) => text.toLowerCase().includes(hint));
  const advertisedBonus = /\b(?:100%|200%|500%|no[- ]deposit|free spins|welcome bonus)\b/i.test(text);
  const usableTitle = title && !/^(?:url source|markdown content|published time|warning)\b/i.test(title) ? title : undefined;
  const operatorName = usableTitle?.split(/[|–—·:]/)[0]?.trim().slice(0, 120);
  const providerMatch = text.match(/(?:powered by|provider|software by)[:\s-]{1,10}([A-Z][A-Za-z0-9 &.'’\-]{2,40})/i);
  const gameMatch = text.match(/<h1[^>]*>([\s\S]{2,120}?)<\/h1>/i);
  return {
    data: { copyrightYears, licenceMentions, brandHints, advertisedBonus, blocked: false, method, detail, bytes },
    title: usableTitle,
    text: text.slice(0, 40_000),
    licenceNumber,
    legalEntity,
    operatorName,
    providerName: providerMatch?.[1]?.trim(),
    gameTitle: html ? decode(gameMatch?.[1] ?? "").replace(/\s+/g, " ").trim() || undefined : undefined
  };
}

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return (await response.text()).slice(0, MAX_BYTES);
  const decoder = new TextDecoder();
  let output = "";
  let total = 0;
  try {
    while (total < MAX_BYTES) {
      const part = await reader.read();
      if (part.done) break;
      const chunk = part.value.subarray(0, MAX_BYTES - total);
      total += chunk.byteLength;
      output += decoder.decode(chunk, { stream: true });
      if (total >= MAX_BYTES) { await reader.cancel(); break; }
    }
  } finally { reader.releaseLock(); }
  return output + decoder.decode();
}

/** Only well-formed public hosts; blocks private ranges and credentialed URLs. */
export function isPublicHost(hostname: string): boolean {
  const host = normalizeHost(hostname);
  if (!host.includes(".") || host === "localhost" || /\.(?:local|internal|localhost)$/.test(host)) return false;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    const [a, b] = host.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)) return false;
  }
  return true;
}

/** Per-request ceiling: a hanging host must never stall a scan. */
const DIRECT_TIMEOUT_MS = 7_000;
const READER_TIMEOUT_MS = 22_000;

function withTimeout<T>(task: (signal: AbortSignal) => Promise<T>, ms: number, parent?: AbortSignal): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("timeout")), ms);
  const onAbort = () => controller.abort(parent?.reason);
  parent?.addEventListener("abort", onAbort, { once: true });
  return task(controller.signal).finally(() => {
    clearTimeout(timer);
    parent?.removeEventListener("abort", onAbort);
  });
}

export async function readPage(url: string, options: { fetcher?: typeof fetch; signal?: AbortSignal; html?: string; htmlUrl?: string } = {}): Promise<PageRead> {
  const fetcher = options.fetcher ?? fetch.bind(globalThis);
  let target: URL;
  try { target = new URL(url); } catch { return { data: { copyrightYears: [], licenceMentions: [], brandHints: [], advertisedBonus: false, blocked: false, method: "none", detail: "The URL could not be parsed." } }; }
  if (!["http:", "https:"].includes(target.protocol) || target.username || target.password || !isPublicHost(target.hostname)) {
    return { data: { copyrightYears: [], licenceMentions: [], brandHints: [], advertisedBonus: false, blocked: false, method: "none", detail: "Private, local or credentialed hosts are not read." } };
  }
  let directError = "";
  let direct: PageRead | undefined;

  // Relay-supplied HTML: the same analysis path as a direct fetch, but the bytes
  // came from the server so CORS, bot walls and redirects are not a factor.
  if (options.html && options.html.length > 200) {
    const relayed = analyse(visibleText(options.html), options.html, "direct", options.htmlUrl ? `via relay (${options.htmlUrl})` : "via relay", options.html.length);
    // Any real title is enough to use this read: the clone profile and the
    // publisher check both depend on it, and a second fetch would add nothing.
    const rich = relayed.data.licenceMentions.length > 0 || relayed.legalEntity || Boolean(relayed.title) || (relayed.data.bytes ?? 0) > 40_000;
    if (rich) return { ...relayed, data: { ...relayed.data, method: "direct" } };
    direct = relayed;
  }

  try {
    const response = await withTimeout(
      (signal) => fetcher(target.toString(), { headers: { Accept: "text/html,application/xhtml+xml" }, signal, redirect: "follow" }),
      DIRECT_TIMEOUT_MS,
      options.signal
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const type = response.headers.get("content-type") ?? "";
    if (!/text\/html|application\/xhtml/i.test(type)) throw new Error(`not HTML (${type || "unknown type"})`);
    const html = await readLimited(response);
    const result = analyse(visibleText(html), html, "direct", undefined, html.length);
    // The page answered. Keep it even when it is a thin single-page-app shell: the
    // reader fallback below can still add licence and entity text, and a reachable
    // page is itself evidence that the operator exists.
    if (result.data.licenceMentions.length || result.legalEntity || result.title) return result;
    direct = result;
  } catch (error) {
    directError = error instanceof Error ? error.message : String(error);
  }
  // A page that already returned rich static HTML does not need the reader round-trip.
  if (direct && (direct.data.bytes ?? 0) > 40_000 && direct.data.licenceMentions.length > 0) {
    return { ...direct, data: { ...direct.data, method: "direct" } };
  }
  try {
    // Only fall back to the reader when the direct page was genuinely thin; a page
    // that already answered keeps the scan fast.
    const readerResponse = await withTimeout(
      (signal) => fetcher(`https://r.jina.ai/${target.toString()}`, { headers: { Accept: "text/plain" }, signal }),
      READER_TIMEOUT_MS,
      options.signal
    );
    if (!readerResponse.ok) throw new Error(`Reader HTTP ${readerResponse.status}`);
    const raw = await readerResponse.text();
    const text = raw.slice(0, 600_000);
    // The reader returns a "Title:" line before the body; without it a text-only
    // read looks untitled and the clone profile loses its brand comparison.
    const fromReader = analyse(text, undefined, "reader", undefined, text.length);
    if (!fromReader.title) {
      const readerTitle = raw.match(/^Title:\s*(.+)$/m)?.[1]?.trim();
      if (readerTitle) fromReader.title = readerTitle.replace(/^Title:\s*/i, "").trim().slice(0, 200);
    }
    if (!fromReader.operatorName && fromReader.title) {
      fromReader.operatorName = fromReader.title.split(/[|–—·:]/)[0]?.trim().slice(0, 120);
    }
    // Merge: the reader sees rendered client-side content the direct fetch cannot.
    if (direct) {
      return {
        ...fromReader,
        title: fromReader.title ?? direct.title,
        data: {
          ...fromReader.data,
          copyrightYears: [...new Set([...(fromReader.data.copyrightYears ?? []), ...(direct.data.copyrightYears ?? [])])],
          brandHints: [...new Set([...(fromReader.data.brandHints ?? []), ...(direct.data.brandHints ?? [])])],
          advertisedBonus: fromReader.data.advertisedBonus || direct.data.advertisedBonus,
          method: "direct+reader"
        }
      };
    }
    return fromReader;
  } catch (error) {
    const readerError = error instanceof Error ? error.message : String(error);
    // Direct fetch worked but the reader did not: report the page as read, not blocked.
    if (direct) return direct;
    return {
      data: { copyrightYears: [], licenceMentions: [], brandHints: [], advertisedBonus: false, blocked: true, method: "none", detail: `Direct: ${directError}. Reader: ${readerError}` }
    };
  }
}
