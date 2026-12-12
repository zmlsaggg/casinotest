# Optional probe relay

> **The deployed site ships without it.** `pages.yml` builds with
> `VITE_RELAY_URL` empty (from the `RELAY_URL` repo variable, unset by default),
> and the build fails if the bundle references a hosted backend. So this project
> can be deleted with no feature loss on the site; re-attach one any time by
> setting `RELAY_URL`. What the browser does on its own is measured in
> `public/data/direct-cors-probe.json`, `cors-proxy-probe.json` and
> `jina-probe.json`.

The scan is designed to work **without** this. Regulator matching, warning lists,
catalogue lookup, URL structure and the verdict all run locally against the
snapshot shipped in `public/data/`. The relay only fills in the *network-side*
evidence a browser cannot collect itself:

| Check | Browser alone | With relay |
|---|---|---|
| DNS (SOA/NS/MX, NXDOMAIN vs SERVFAIL) | dns.google sends `*`, Cloudflare as backup | real answers, six requests in one |
| RDAP registration age | registry endpoints (Verisign, IANA-adjacent) answer CORS directly | any tld via bootstrap, registrar + events |
| Page text (licence, entity) | `r.jina.ai` reader for sites that block CORS | always, with redirects |
| Review platforms | Trustpilot and ScamAdviser through the reader; Casino Guru's own rating needs the relay | fetched and parsed |
| Abuse feeds (OpenPhish, URLhaus, Spamhaus) | OpenPhish sends `*`; the others are dead endpoints | fetched once, reused |

Verdicts never depend on it: a licensed operator is still `real` from the local
snapshot, and a missing relay is reported as "unavailable — not scored", never as
"clean".

## Deploying it somewhere

The function is standard `Deno.serve` — deploy it to whatever fits your quota.
It has no database, no auth and no secrets; it is read-only HTTP. That makes it a
good fit for the free tier of nearly any host:

- **Supabase Edge Functions** — free plan is **500,000 invocations/month**, and
  edge functions keep working while the project is paused (only the database
  sleeps). If the free project slots are needed for real databases, a second free
  *organization* is allowed and adds two more slots.
- **Deno Deploy** — free tier is generous for small read-only handlers.
- **Cloudflare Workers** — free tier 100,000 requests/day; `Deno.serve` body is
  compatible with the `fetch(url)` API and only needs the handler signature changed.
- **Your own box** — `deno run --allow-net --allow-env relay/index.ts`.

After deploying, point the app at it with a build variable — no code change:

```
VITE_RELAY_URL=https://<your-host>/probe
```

(Set it in the Pages workflow, or in `.env.local` for a local build.) Set it to an
empty string to ship a build with no relay at all. Update
`scripts/probe-relay.mjs` (`SLOTVERIFIER_RELAY`) as well so CI keeps checking the
contract of whichever host you use.

## Local development

`npm run dev` starts `scripts/relay-dev.mjs` on :4174 and Vite proxies `/relay`
to it, so local scans exercise every check with no cloud account at all. The dev
relay also serves recorded payloads from `scripts/fixtures/relay/` for hosts the
sandbox cannot reach.

## Running with no relay at all

This is the default. `HOSTED_RELAY` is empty unless `VITE_RELAY_URL` is set, and
the deployed bundle is asserted to contain no backend URL at all.

The live CI workflow `.github/workflows/live-scan.yml` runs the whole pipeline
with `useRelay: false` against the real internet and commits its report to
`public/data/live-scan-report.json`. Last run: `stake.com` → **real 60** (register
hit, RDAP 1998, Trustpilot 78/100), `hotskins31.ai` → **fake 0** (clone profile).
