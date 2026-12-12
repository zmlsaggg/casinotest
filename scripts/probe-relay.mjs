/**
 * Live probe of the Supabase relay edge function.
 *
 * The sandbox only reaches a small allowlist of hosts, so every relay contract is
 * verified from CI instead. This script is the single place that asserts the relay
 * still returns the shapes the browser client expects: DNS answers, RDAP events,
 * page HTML, review pages and threat feeds.
 *
 * Usage: node scripts/probe-relay.mjs [host]
 * Exit code 1 when a required section is broken, so CI fails loudly.
 */
const BASE = process.env.SLOTVERIFIER_RELAY ?? "https://tpvurfuzsemfjbzhtsep.supabase.co/functions/v1/probe";
const host = process.argv[2] ?? "stake.com";
const report = { generatedAt: new Date().toISOString(), base: BASE, host, sections: {} };
let failures = 0;

const timeout = (ms) => AbortSignal.timeout(ms);

async function call(kind, target) {
  const url = `${BASE}?kind=${kind}&host=${encodeURIComponent(target)}`;
  const started = Date.now();
  try {
    const response = await fetch(url, { signal: timeout(45_000), headers: { accept: "application/json" } });
    const body = await response.text();
    let data;
    try { data = JSON.parse(body); } catch { data = undefined; }
    return { ok: response.ok, status: response.status, ms: Date.now() - started, bytes: body.length, cors: response.headers.get("access-control-allow-origin"), data, body: data ? undefined : body.slice(0, 300) };
  } catch (error) {
    return { ok: false, status: 0, ms: Date.now() - started, error: String(error).slice(0, 200) };
  }
}

const check = (name, passed, detail) => {
  report.sections[name] = { ...report.sections[name], passed, detail };
  if (!passed) failures += 1;
  const status = passed ? "OK  " : "FAIL";
  console.log(`${status} ${name.padEnd(22)} ${detail}`);
};

/* 1. DNS: both resolvers, records actually parsed. */
{
  const result = await call("dns", host);
  const data = result.data ?? {};
  report.sections.dns = { ms: result.ms, cors: result.cors, via: data.via, nameservers: data.nameservers?.length ?? 0 };
  check("dns", Boolean(result.ok && data.answered && (data.nameservers?.length || data.soa)), `via=${data.via ?? "-"} ns=${data.nameservers?.length ?? 0} soa=${data.soa ? "yes" : "no"} ${result.ms}ms`);
  check("dns.cors", result.cors === "*", `access-control-allow-origin=${result.cors}`);
}

/* 2. RDAP: bootstrap resolution and a real registration event. */
{
  const result = await call("rdap", host);
  const data = result.data ?? {};
  const events = (data.data?.events ?? []).map((event) => event.eventAction).filter(Boolean);
  const registrars = (data.data?.entities ?? []).filter((entity) => (entity.roles ?? []).includes("registrar"));
  report.sections.rdap = { ok: data.ok, via: data.via, events };
  check("rdap", Boolean(data.ok && events.length), `events=${events.join(",") || "none"} registrar=${registrars.length} ${result.ms}ms`);
}

/* 3. Page fetch: a real casino page in HTML. */
{
  const result = await call("page", "https://stake.com/");
  const data = result.data ?? {};
  const looksHtml = /<html|<body|__NEXT_DATA__|<!doctype/i.test(data.body ?? "");
  report.sections.page = { status: data.status, role: data.role, classification: data.classification };
  check("page", Boolean(data.ok && looksHtml), `status=${data.status} role=${data.role ?? "-"} bytes=${(data.body ?? "").length}`);
}

/* 4. Reviews: at least one platform answers with a rating or a block we can name. */
{
  const result = await call("reviews", host);
  const data = result.data ?? {};
  const reached = Object.entries(data).filter(([, value]) => value?.ok).map(([key]) => key);
  const plausible = Object.values(data).some((value) => value?.ok && (value.rating !== undefined || /casino|trust|review/i.test(value.body ?? "")));
  report.sections.reviews = { reached };
  check("reviews", plausible || reached.length >= 2, `reached=${reached.join(",") || "none"} ${result.ms}ms`);
}

/* 5. Threats: the phishing feed must answer with a parsed list. */
{
  const result = await call("threats", host);
  const data = result.data ?? {};
  report.sections.threats = { feeds: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, { ok: value?.ok, status: value?.status }])) };
  const feeds = Object.values(data).filter((value) => value?.ok).length;
  check("threats", feeds >= 1, `feeds answering=${feeds}`);
}

console.log(failures ? `\n${failures} section(s) failing` : "\nrelay contract intact");
await import("node:fs/promises").then(({ writeFile }) => writeFile("public/data/relay-probe.json", JSON.stringify(report, null, 2)));
process.exitCode = failures ? 1 : 0;
