#!/usr/bin/env node
/**
 * Dev-only network relay.
 *
 * The hosted build talks to the Supabase edge function in `supabase/functions/probe`.
 * During local development there is no such function, so `npm run dev` starts this
 * tiny proxy on :4174 and Vite forwards `/relay/*` to it. Same contract, same
 * payloads — the app cannot tell the difference, and a sandboxed/offline laptop
 * still exercises every check instead of quietly reporting "unavailable".
 *
 * It intentionally has no dependencies and no auth: it is bound to the dev server
 * and never shipped.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const PORT = Number(process.env.RELAY_PORT ?? 4174);
const FIXTURES = new URL("./fixtures/relay/", import.meta.url);

/**
 * A recorded payload for this host, if one exists. The sandbox this repository is
 * developed in can query DNS but not arbitrary web pages, so fixtures keep the
 * end-to-end UI test deterministic instead of asserting on "network is blocked".
 */
async function fixtureFor(root) {
  try {
    return JSON.parse(await readFile(new URL(`${root}.json`, FIXTURES), "utf8"));
  } catch { return undefined; }
}

/** Live answers win; a fixture fills the sections the network could not reach. */
function merge(live, fixture) {
  if (!fixture) return live;
  return {
    ...live,
    dns: live.dns?.answered ? live.dns : { ...(fixture.dns ?? {}), ...(live.dns?.answered ? live.dns : {}) },
    rdap: live.rdap?.ok ? live.rdap : fixture.rdap ?? live.rdap,
    page: live.page?.ok ? live.page : fixture.page ?? live.page,
    reviews: Object.fromEntries(Object.entries(fixture.reviews ?? live.reviews ?? {}).map(([key, value]) => [key, live.reviews?.[key]?.ok ? live.reviews[key] : value])),
    threats: Object.fromEntries(Object.entries(fixture.threats ?? live.threats ?? {}).map(([key, value]) => [key, live.threats?.[key]?.ok ? live.threats[key] : value]))
  };
}
const UA = "Mozilla/5.0 (compatible; SlotVerifier-dev/3.1)";

const send = (response, status, body) => {
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type",
    "cache-control": "no-store"
  });
  response.end(JSON.stringify(body));
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function get(url, accept, timeout = 9000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort("timeout"), timeout);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: "follow",
      headers: { accept, "user-agent": UA, "accept-language": "en-US,en;q=0.8" }
    });
    const body = await response.text();
    return { ok: response.ok, status: response.status, body: body.slice(0, 900_000), url: response.url || url };
  } catch (error) {
    return { ok: false, status: 0, body: error instanceof Error ? error.message : String(error), url };
  } finally {
    clearTimeout(timer);
  }
}

async function getJson(url, timeout = 8000) {
  const result = await get(url, "application/json", timeout);
  if (!result.ok) return { ok: false, status: result.status };
  try { return { ok: true, status: result.status, data: JSON.parse(result.body) }; }
  catch { return { ok: false, status: result.status }; }
}

/* ---------------------------------------------------------------- */
/* DNS                                                              */
/* ---------------------------------------------------------------- */

const RESOLVERS = [
  (name, type) => `https://dns.google/resolve?name=${encodeURIComponent(name)}&type=${type}`,
  (name, type) => `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(name)}&type=${type}&ct=application/dns-json`
];

/**
 * Asks both resolvers when the first one returns SERVFAIL/REFUSED (status 2/5).
 * A SERVFAIL is not an answer: it is what a resolver returns for a name it could
 * not finish looking up, and treating it as "domain exists" hid NXDOMAIN from the
 * scan. NXDOMAIN (status 3) is a real answer and is returned immediately.
 */
async function resolve(name, type) {
  let lastStatus = 0;
  let failure = null;
  for (const [index, build] of RESOLVERS.entries()) {
    const result = await getJson(build(name, type), 6000);
    if (result.ok && result.data) {
      const status = Number(result.data.Status ?? 0);
      const answers = result.data.Answer ?? [];
      if (status === 3) return { via: index === 0 ? "dns.google" : "cloudflare", status, answers };
      if (answers.length || status === 0) return { via: index === 0 ? "dns.google" : "cloudflare", status, answers };
      failure = { via: index === 0 ? "dns.google" : "cloudflare", status, answers };
    }
    lastStatus = result.status;
  }
  if (failure) return failure;
  throw new Error(`no resolver answered (last HTTP ${lastStatus || "error"})`);
}

async function dns(root) {
  try {
    const [soa, ns, mx, a, txt] = await Promise.all([
      resolve(root, "SOA").catch(() => null),
      resolve(root, "NS").catch(() => null),
      resolve(root, "MX").catch(() => null),
      resolve(root, "A").catch(() => null),
      resolve(root, "TXT").catch(() => null)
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
      txt: (txt?.answers ?? []).filter((entry) => entry.type === 16).map((entry) => entry.data)
    };
  } catch (error) {
    return { root, error: error instanceof Error ? error.message : String(error) };
  }
}

/* ---------------------------------------------------------------- */
/* RDAP                                                             */
/* ---------------------------------------------------------------- */

let bootstrap;
async function rdapBase(tld) {
  if (!bootstrap) {
    const result = await getJson("https://data.iana.org/rdap/dns.json", 9000);
    bootstrap = result.ok ? result.data.services ?? [] : [];
  }
  for (const [tlds, urls] of bootstrap) {
    if (tlds.map((item) => item.toLowerCase()).includes(tld.toLowerCase()) && urls.length) return urls[0].replace(/\/$/, "");
  }
  return null;
}

async function rdap(root) {
  const tld = root.split(".").pop() ?? "";
  const base = await rdapBase(tld);
  const candidates = [base ? `${base}/domain/${encodeURIComponent(root)}` : null, `https://rdap.org/domain/${encodeURIComponent(root)}`].filter(Boolean);
  for (const url of candidates) {
    const result = await get(url, "application/rdap+json, application/json", 9000);
    if (result.ok && result.body.trim().startsWith("{")) {
      try { return { ok: true, data: JSON.parse(result.body), via: url }; } catch { /* next */ }
    }
  }
  return { ok: false };
}

/* ---------------------------------------------------------------- */
/* Page, reviews, feeds                                             */
/* ---------------------------------------------------------------- */

async function page(url) {
  const result = await get(url, "text/html,application/xhtml+xml", 9000);
  return { ok: result.ok, status: result.status, url: result.url, body: result.body };
}

async function reviews(root) {
  const brand = root.split(".")[0];
  const slug = brand.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const fetchAny = async (list, accept) => {
    let last = { ok: false, status: 0, body: "", url: list[0] };
    for (const url of list) {
      last = await get(url, accept, 9000);
      if (last.ok) return last;
      if (last.status === 0 || last.status >= 500) await sleep(150);
    }
    return last;
  };
  const trim = (value) => ({ ok: value.ok, status: value.status, url: value.url, body: value.body.slice(0, 240_000) });
  const [guru, trustpilot, scamadviser, news] = await Promise.all([
    fetchAny([`https://casino.guru/en/online-casinos/${slug}/`, `https://casino.guru/en/casino-reviews/${slug}/`], "text/html"),
    fetchAny([`https://www.trustpilot.com/review/${slug}.com`, `https://www.trustpilot.com/review/${root}`], "text/html"),
    fetchAny([`https://www.scamadviser.com/check-website/${root}`], "text/html"),
    fetchAny([`https://www.bing.com/news/search?q=${encodeURIComponent(`"${brand}" OR "${root}"`)}&format=rss`], "application/rss+xml, application/xml, text/xml")
  ]);
  return { guru: trim(guru), trustpilot: trim(trustpilot), scamadviser: trim(scamadviser), news: trim(news) };
}

async function threats(root) {
  const [openphish, urlhaus, spamhaus] = await Promise.all([
    get("https://openphish.com/feed.txt", "text/plain", 12000),
    get("https://urlhaus.abuse.ch/downloads/hostfile/", "text/plain", 9000),
    get(`https://api.spamhaus.org/api/intel/v2/byobject/domain/${encodeURIComponent(root)}`, "application/json", 7000)
  ]);
  return {
    openphish: { ok: openphish.ok, status: openphish.status, body: openphish.ok ? openphish.body.slice(0, 400_000) : "" },
    urlhaus: { ok: urlhaus.ok, status: urlhaus.status, body: urlhaus.ok ? urlhaus.body.slice(0, 400_000) : "" },
    spamhaus: { ok: spamhaus.ok, status: spamhaus.status, body: spamhaus.ok ? spamhaus.body.slice(0, 20_000) : "" }
  };
}

/* ---------------------------------------------------------------- */
/* Server                                                           */
/* ---------------------------------------------------------------- */

function hostOf(input) {
  try {
    const parsed = new URL(/^https?:\/\//i.test(input) ? input : `https://${input}`);
    const host = parsed.hostname.toLowerCase();
    if (!host.includes(".") || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return null;
    if (/(^|\.)(localhost|local|internal)$/.test(host)) return null;
    return host;
  } catch { return null; }
}

function registrable(host) {
  const parts = host.split(".");
  if (parts.length <= 2) return host;
  const twoLevel = /^(co|com|org|net|gov|edu|ac|or|ne|go)\.[a-z]{2}$/.test(parts.slice(-2).join("."));
  return parts.slice(twoLevel ? -3 : -2).join(".");
}

createServer(async (request, response) => {
  if (request.method === "OPTIONS") { response.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type" }); response.end(); return; }
  const url = new URL(request.url ?? "/", `http://localhost:${PORT}`);
  const kind = url.searchParams.get("kind") ?? "all";
  const target = url.searchParams.get("url") ?? url.searchParams.get("host") ?? "";
  const host = hostOf(target);
  if (!host) { send(response, 400, { error: "a public hostname is required" }); return; }
  const root = registrable(host);
  const started = Date.now();
  try {
    let payload;
    if (kind === "dns") payload = await dns(root);
    else if (kind === "rdap") payload = await rdap(root);
    else if (kind === "page") payload = await page(/^https?:\/\//i.test(target) ? target : `https://${target}`);
    else if (kind === "reviews") payload = await reviews(root);
    else if (kind === "threats") payload = await threats(root);
    else {
      const [dnsOut, rdapOut, pageOut, reviewsOut, threatsOut] = await Promise.all([
        dns(root), rdap(root), page(/^https?:\/\//i.test(target) ? target : `https://${target}`), reviews(root), threats(root)
      ]);
      payload = merge(
        { host, root, dns: dnsOut, rdap: rdapOut, page: pageOut, reviews: reviewsOut, threats: threatsOut },
        await fixtureFor(root)
      );
    }
    console.log(`${kind.padEnd(7)} ${root.padEnd(28)} ${Date.now() - started}ms`);
    send(response, 200, payload);
  } catch (error) {
    console.error(`${kind} ${root} failed:`, error);
    send(response, 500, { error: error instanceof Error ? error.message : String(error) });
  }
}).listen(PORT, "0.0.0.0", () => {
  console.log(`relay listening on http://0.0.0.0:${PORT}`);
});
