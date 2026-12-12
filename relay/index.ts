// Slot Verifier probe relay — deployable Deno edge function.
//
// Runs the network checks a browser cannot do: DNS over HTTPS (Google first,
// Cloudflare second), RDAP through IANA's bootstrap, the submitted page, review
// platforms and public abuse feeds. One request returns all of it, so the browser
// spends one connection instead of eight blocked cross-origin ones.
//
// Every upstream is best-effort. A source that fails is reported as failed and is
// never turned into evidence; nothing here makes a verdict.
//
// Deploy:  supabase functions deploy probe  (see relay/README.md)
// Run:     deno run --allow-net relay/index.ts

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Max-Age": "86400",
};

const UA = "Mozilla/5.0 (compatible; SlotVerifier/3.1; +https://zmlsaggg.github.io/casinotest/)";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function get(url: string, accept: string, timeout = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("timeout"), timeout);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: { accept, "user-agent": UA, "accept-language": "en-US,en;q=0.8" },
    });
    const body = await response.text();
    return { ok: response.ok, status: response.status, body: body.slice(0, 900_000), url: response.url || url };
  } catch (error) {
    return { ok: false, status: 0, body: error instanceof Error ? error.message : String(error), url };
  } finally {
    clearTimeout(timer);
  }
}

async function getJson<T>(url: string, timeout = 7000): Promise<{ ok: boolean; status: number; data?: T }> {
  const result = await get(url, "application/json", timeout);
  if (!result.ok) return { ok: false, status: result.status };
  try {
    return { ok: true, status: result.status, data: JSON.parse(result.body) as T };
  } catch {
    return { ok: false, status: result.status };
  }
}

/* ------------------------------------------------------------------ */
/* DNS over HTTPS                                                     */
/* ------------------------------------------------------------------ */

interface DohAnswer { Status?: number; Answer?: Array<{ type: number; data: string }> }

const RESOLVERS = [
  (name: string, type: string) => `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=${type}`,
  (name: string, type: string) => `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}&ct=application/dns-json`,
];

/**
 * Asks the second resolver when the first returns SERVFAIL/REFUSED (2/5): those
 * are "could not finish the lookup", not "the name exists". NXDOMAIN (3) is a
 * real answer and is returned immediately.
 */
async function resolve(name: string, type: string) {
  let lastStatus = 0;
  let failure: { via: string; status: number; answers: Array<{ type: number; data: string }> } | null = null;
  for (const [index, build] of RESOLVERS.entries()) {
    const via = index === 0 ? "dns.google" : "cloudflare";
    const result = await getJson<DohAnswer>(build(name, type), 6000);
    if (result.ok && result.data) {
      const status = Number(result.data.Status ?? 0);
      const answers = result.data.Answer ?? [];
      if (status === 3 || answers.length || status === 0) return { via, status, answers };
      failure = { via, status, answers };
    } else {
      lastStatus = result.status;
    }
  }
  if (failure) return failure;
  throw new Error(`no resolver answered (last HTTP ${lastStatus || "error"})`);
}

async function dns(root: string) {
  try {
    const [soa, ns, mx, a, txt] = await Promise.all([
      resolve(root, "SOA").catch(() => null),
      resolve(root, "NS").catch(() => null),
      resolve(root, "MX").catch(() => null),
      resolve(root, "A").catch(() => null),
      resolve(root, "TXT").catch(() => null),
    ]);
    const first = [soa, ns, mx, a, txt].find(Boolean);
    return {
      root,
      via: first ? first.via : null,
      nxdomain: first ? first.status === 3 : false,
      answered: Boolean(first),
      soa: soa?.answers.find((entry) => entry.type === 6)?.data,
      nameservers: (ns?.answers ?? []).filter((entry) => entry.type === 2).map((entry) => entry.data.replace(/\.$/, "")),
      mail: (mx?.answers ?? []).filter((entry) => entry.type === 15).map((entry) => entry.data.toLowerCase()),
      addresses: (a?.answers ?? []).filter((entry) => entry.type === 1).map((entry) => entry.data),
      txt: (txt?.answers ?? []).filter((entry) => entry.type === 16).map((entry) => entry.data),
    };
  } catch (error) {
    return { root, error: error instanceof Error ? error.message : String(error) };
  }
}

/* ------------------------------------------------------------------ */
/* RDAP with IANA bootstrap                                           */
/* ------------------------------------------------------------------ */

const RDAP_BOOTSTRAP = "https://data.iana.org/rdap/dns.json";
const rdapCache = new Map<string, string | null>();

async function rdapBase(tld: string): Promise<string | null> {
  if (rdapCache.has(tld)) return rdapCache.get(tld) ?? null;
  const boot = await getJson<{ services?: Array<[string[], string[]]> }>(RDAP_BOOTSTRAP, 8000);
  let base: string | null = null;
  if (boot.ok && boot.data?.services) {
    for (const [tlds, urls] of boot.data.services) {
      if (tlds.map((item) => item.toLowerCase()).includes(tld.toLowerCase()) && urls.length) {
        base = urls[0].replace(/\/$/, "");
        break;
      }
    }
  }
  rdapCache.set(tld, base);
  return base;
}

async function rdap(root: string) {
  const tld = root.split(".").pop() ?? "";
  const base = await rdapBase(tld);
  const candidates = [
    base ? `${base}/domain/${encodeURIComponent(root)}` : null,
    `https://rdap.org/domain/${encodeURIComponent(root)}`,
  ].filter(Boolean) as string[];
  for (const url of candidates) {
    const result = await get(url, "application/rdap+json, application/json", 8000);
    if (result.ok && result.body.trim().startsWith("{")) {
      try { return { ok: true, data: JSON.parse(result.body), via: url }; } catch { /* next */ }
    }
  }
  return { ok: false };
}

/* ------------------------------------------------------------------ */
/* Page, reviews, feeds                                               */
/* ------------------------------------------------------------------ */

const REVIEW_SLUG = (brand: string) => brand.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

async function page(url: string) {
  const result = await get(url, "text/html,application/xhtml+xml", 9000);
  return { ok: result.ok, status: result.status, url: result.url, body: result.body };
}

async function reviews(root: string) {
  const brand = root.split(".")[0];
  const slug = REVIEW_SLUG(brand);
  const fetchAny = async (list: string[], accept: string) => {
    let last = { ok: false, status: 0, body: "", url: list[0] };
    for (const url of list) {
      last = await get(url, accept, 9000);
      if (last.ok) return last;
      if (last.status === 0 || last.status >= 500) await sleep(150);
    }
    return last;
  };
  const trim = (value: { ok: boolean; status: number; body: string; url: string }) => ({
    ok: value.ok, status: value.status, url: value.url, body: value.body.slice(0, 240_000),
  });
  const [guru, trustpilot, scamadviser, news] = await Promise.all([
    fetchAny([`https://casino.guru/en/online-casinos/${slug}/`, `https://casino.guru/en/casino-reviews/${slug}/`], "text/html"),
    fetchAny([`https://www.trustpilot.com/review/${slug}.com`, `https://www.trustpilot.com/review/${root}`], "text/html"),
    fetchAny([`https://www.scamadviser.com/check-website/${root}`], "text/html"),
    fetchAny([`https://www.bing.com/news/search?q=${encodeURIComponent(`"${brand}" OR "${root}"`)}&format=rss`], "application/rss+xml, application/xml, text/xml"),
  ]);
  return { guru: trim(guru), trustpilot: trim(trustpilot), scamadviser: trim(scamadviser), news: trim(news) };
}

async function threats(root: string) {
  const [openphish, urlhaus, spamhaus] = await Promise.all([
    get("https://openphish.com/feed.txt", "text/plain", 12000),
    get("https://urlhaus.abuse.ch/downloads/hostfile/", "text/plain", 9000),
    get(`https://api.spamhaus.org/api/intel/v2/byobject/domain/${encodeURIComponent(root)}`, "application/json", 7000),
  ]);
  return {
    openphish: { ok: openphish.ok, status: openphish.status, body: openphish.ok ? openphish.body.slice(0, 400_000) : "" },
    urlhaus: { ok: urlhaus.ok, status: urlhaus.status, body: urlhaus.ok ? urlhaus.body.slice(0, 400_000) : "" },
    spamhaus: { ok: spamhaus.ok, status: spamhaus.status, body: spamhaus.ok ? spamhaus.body.slice(0, 20_000) : "" },
  };
}

/* ------------------------------------------------------------------ */
/* Input handling                                                     */
/* ------------------------------------------------------------------ */

function hostOf(input: string): string | null {
  try {
    const parsed = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
    const host = parsed.hostname.toLowerCase();
    if (!host.includes(".") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
    if (/(^|\.)(localhost|local|internal)$/.test(host)) return null;
    return host;
  } catch {
    return null;
  }
}

/** Public-suffix subset that matters for the registries this project reads. */
function registrable(host: string): string {
  const parts = host.split(".");
  if (parts.length <= 2) return host;
  const twoLevel = /^(co|com|org|net|gov|edu|ac|or|ne|go)\.[a-z]{2}$/.test(parts.slice(-2).join("."));
  return parts.slice(twoLevel ? -3 : -2).join(".");
}

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const url = new URL(request.url);
  const kind = url.searchParams.get("kind") ?? "all";
  const target = url.searchParams.get("url") ?? url.searchParams.get("host") ?? "";
  const host = hostOf(target);
  if (!host) return json({ error: "a public hostname is required" }, 400);
  const root = registrable(host);
  try {
    if (kind === "dns") return json(await dns(root));
    if (kind === "rdap") return json(await rdap(root));
    if (kind === "page") return json(await page(/^https?:\/\//i.test(target) ? target : `https://${target}`));
    if (kind === "reviews") return json(await reviews(root));
    if (kind === "threats") return json(await threats(root));
    const [dnsOut, rdapOut, pageOut, reviewsOut, threatsOut] = await Promise.all([
      dns(root),
      rdap(root),
      page(/^https?:\/\//i.test(target) ? target : `https://${target}`),
      reviews(root),
      threats(root),
    ]);
    return json({ host, root, dns: dnsOut, rdap: rdapOut, page: pageOut, reviews: reviewsOut, threats: threatsOut });
  } catch (error) {
    return json({ error: error instanceof Error ? error.message : String(error) }, 500);
  }
});
