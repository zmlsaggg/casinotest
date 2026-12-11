<div align="center">

# Slot Verifier

### Know what’s behind the spin.

**Independent, evidence-first checks for casino domains, operator licence claims and slot-game provenance.**

[![CI](https://github.com/zmlsaggg/casinotest/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/zmlsaggg/casinotest/actions/workflows/ci.yml)
[![GitHub Pages](https://github.com/zmlsaggg/casinotest/actions/workflows/pages.yml/badge.svg?branch=main)](https://github.com/zmlsaggg/casinotest/actions/workflows/pages.yml)
[![Stars](https://img.shields.io/github/stars/zmlsaggg/casinotest?style=flat)](https://github.com/zmlsaggg/casinotest/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/zmlsaggg/casinotest?style=flat)](https://github.com/zmlsaggg/casinotest/commits/main)
[![TypeScript](https://img.shields.io/badge/TypeScript-Vite-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

**[Launch the live checker](https://zmlsaggg.github.io/casinotest/)** · **[Report a bug](https://github.com/zmlsaggg/casinotest/issues)** · **[Browse source](https://github.com/zmlsaggg/casinotest)**

</div>

---

## What is Slot Verifier?

Slot Verifier is a browser-based due-diligence tool for investigating online casino websites and slot-game identity. Submit a casino or game URL, inspect its domain signals, compare operator and game claims against imported primary-source records, and follow direct links to regulator registers.

It is designed to separate **evidence** from **marketing claims**. A padlock, a familiar logo, a casino's own licence badge or a newly registered domain cannot establish whether an operator is authorised.

> **Important:** Slot Verifier is an investigative aid, not a regulator, legal opinion, casino endorsement or guarantee that a live game binary is genuine. An **Unverified** result means the available evidence is incomplete or inconclusive — it does not automatically mean a site is fraudulent.

## Project at a glance

<div align="center">

[![Repository card](https://github-readme-stats.vercel.app/api/pin/?username=zmlsaggg&repo=casinotest&theme=transparent&hide_border=true)](https://github.com/zmlsaggg/casinotest)

</div>

| Capability | What it does |
|---|---|
| Casino URL inspection | Parses hostnames, HTTPS, credentials, IDNs and suspicious URL patterns |
| Automatic page metadata | Attempts to extract operator, legal entity, disclosed licence number, game title and provider from HTML metadata and Schema.org |
| Domain intelligence | Looks up public RDAP registration dates and nameservers |
| Regulator evidence | Compares imported licensees, exact domains, trading names, status, jurisdiction and permitted activities |
| Warning-list checks | Flags exact-domain matches in imported regulator warning records |
| Slot provenance | Compares title, provider, software version, certificate reference, digital signature and RTP when source data exists |
| UKGC register import | Joins the four official business-register CSV exports locally in the browser |
| Sweden and Malta | Links directly to Spelinspektionen and MGA primary-source lookup portals |

## Evidence sources

### United Kingdom — UK Gambling Commission

Import the four official CSV exports from the [UKGC business-register download page](https://www.gamblingcommission.gov.uk/public-register/businesses/download):

1. Businesses
2. Licences
3. Domain names
4. Trading names

Enter the register's own **Last updated** date from the [business register](https://www.gamblingcommission.gov.uk/public-register/businesses), then select all four files using **Import 4 UKGC CSVs**. The importer joins records by account number and processes the files locally; it does not upload or persist the CSVs.

Coverage is limited to the UKGC business register for Great Britain. The import does not provide a worldwide casino directory, slot-provider catalogue or complete warning list. Review the [UKGC terms of use](https://www.gamblingcommission.gov.uk/terms-of-use) before reusing register data.

### Sweden — Spelinspektionen

- [Official licence register](https://www2.spelinspektionen.se/licens-o-tillstand/licensregister/)

The Swedish regulator's register lists operators with valid licences or permits and relevant registered gaming-site URLs. Compare the exact domain and legal licensee, not just the casino brand.

### Malta — Malta Gaming Authority

- [MGA Licensee Register](https://mgalicenseeregister.mga.org.mt/)
- [MGA URL Checker](https://mgaurlchecker.mga.org.mt/)
- [MGA Unauthorised URLs](https://www.mga.org.mt/player-hub/unauthorised-urls/)

Use the register to look up licensees, authorisation status, URLs and gaming services. Check the URL Checker and unauthorised-URL notices separately.

**Sweden and Malta portals are opened as official external sources for manual confirmation.** They are interactive services; this project does not scrape, mirror or claim automatic ingestion from them. Opening a regulator page does not itself change a scan result to Verified.

## Automatic website inspection

When a URL is submitted, the app attempts to prefill:

- Casino/operator brand
- Legal entity, when published in structured data
- Licence number, when visibly disclosed
- Slot title
- Game provider

It checks Open Graph and standard HTML metadata, page title/description, Schema.org JSON-LD and readable page text. If direct access is blocked or incomplete, it can fall back to the public [Jina Reader](https://r.jina.ai/) service.

**Privacy note:** when the fallback is used, the submitted URL is sent to Jina Reader. Do not submit private, authenticated or sensitive URLs.

**Trust boundary:** website metadata is controlled by the website owner. It can be false, misleading or copied from another operator. Extracted values are convenience-only claims; they are not regulator evidence and cannot independently make a result Verified. Some games only appear after login or inside cross-origin iframes, so automatic detection may be partial. You can still edit the detected fields.

## How verdicts work

| Verdict | Meaning |
|---|---|
| **Verified** | Available, current imported primary records match the submitted claims. This is not a guarantee of honesty or live game integrity. |
| **Suspicious** | A strong conflict or an exact official regulator warning was found. |
| **Unverified** | Evidence is missing, stale or inconclusive. Missing data is not proof of fraud. |

A positive evidence match requires a dated imported snapshot no older than 180 days. The app does not silently treat today's scan date as the source dataset's update date.

### Signals are not proof

- HTTPS protects the connection; it does not prove licensing or honesty.
- A young domain is a weak risk signal. Legitimate sites can also be new.
- RDAP confirms registration metadata, not casino ownership or licensing.
- A casino brand may differ from the legal entity operating the site.
- A provider catalogue match does not authenticate the game currently running in an iframe.
- A test certificate or published RTP is only as useful as the trusted source and exact build match behind it.

## Data format

Bring your own regulator/provider snapshots as JSON. See [the example schema](src/verification-schema.example.json).

Supported records include:

- Operators: legal name, trading names, exact domains, licence number, regulator, status, jurisdiction, permitted activities and source URL.
- Games: exact title, provider, software version, test certificate, test house, digital signature, RTP and source URL.
- Denied URLs: exact domain, regulator, warning reason and official source URL.

No regulator snapshot is bundled as if it were a live global database. Dataset provenance and update date matter.

## Architecture and privacy

- Vite + TypeScript single-page application.
- No application backend, account system or project database.
- Imported JSON and UKGC CSV data are processed in the browser session.
- RDAP and the optional Jina Reader fallback require external network requests.
- Regulator registers open on their own official domains.
- No casino page scripts are executed by the verifier.

## Development

Requires Node.js 20+ (CI uses Node.js 22).

\`\`\`bash
npm install
npm run dev
npm run typecheck
npm test
npm run build
npm run preview
\`\`\`

GitHub Pages is built from Vite's production output. The Pages workflow builds the app and deploys the \`dist/\` directory; Vite's relative asset base supports the repository project path.

## Research and primary references

- [UKGC — What to look at before you gamble](https://www.gamblingcommission.gov.uk/public-and-players/guide/what-to-look-at-before-you-gamble)
- [UKGC — Testing strategy](https://www.gamblingcommission.gov.uk/strategy/testing-strategy-for-compliance-with-remote-gambling-and-software-technical/3-procedure-for-testing)
- [UKGC — RTS 7: Generation of random outcomes](https://www.gamblingcommission.gov.uk/strategy/remote-gambling-and-software-technical-standards/rts-7-generation-of-random-outcomes)
- [MGA — Notice on websites impersonating licensed operators](https://www.mga.org.mt/the-mga-publishes-notice-on-websites-impersonating-licensed-operators/)
- [Spelinspektionen — Licence register](https://www2.spelinspektionen.se/licens-o-tillstand/licensregister/)

---

<div align="center">

**Check the evidence. Follow the source. Don't trust the badge.**

<sub>Open-source project · Built for transparency, cautious verdicts and verifiable sources.</sub>

</div>
