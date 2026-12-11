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

Slot Verifier is a browser-based due-diligence tool for investigating online casino websites and slot-game identity. Paste a casino or slot URL into the single scan field. The app normalises it to the registrable root domain, reads available page metadata, checks the official UKGC snapshot, queries RDAP and searches the public first-page index for independent review-platform coverage.

It is designed to separate **evidence** from **marketing claims**. A padlock, a familiar logo, a casino's own licence badge or a newly registered domain cannot establish whether an operator is authorised.

> **Important:** Slot Verifier is an investigative aid, not a regulator, legal opinion, casino endorsement or guarantee that a live game binary is genuine. An **Unverified** result means the available evidence is incomplete or inconclusive — it does not automatically mean a site is fraudulent.

## Project at a glance

<div align="center">

[![Repository card](https://github-readme-stats.vercel.app/api/pin/?username=zmlsaggg&repo=casinotest&theme=transparent&hide_border=true)](https://github.com/zmlsaggg/casinotest)

</div>

| Capability | What it does |
|---|---|
| Casino URL inspection | Parses hostnames, HTTPS, credentials, IDNs and suspicious URL patterns |
| Automatic page metadata | Extracts operator clues, legal entity, licence text, slot title and provider hints from HTML, Open Graph, Schema.org, script and iframe resource URLs |
| Domain intelligence | Looks up public RDAP registration dates and nameservers for the root domain |
| Regulator evidence | Automatically matches exact root domains against the daily refreshed UKGC register snapshot; optional local JSON/CSV imports remain available |
| Warning-list checks | Flags exact-domain matches in imported regulator warning records |
| Slot provenance | Compares title, provider, software version, certificate reference, digital signature and RTP when source data exists |
| UKGC register import | Joins the four official business-register CSV exports locally in the browser |
| Reputation discovery | Searches Google results through Jina Reader for established independent review/community platforms, scoped to the root domain |\n| Sweden and Malta | Links directly to Spelinspektionen and MGA primary-source lookup portals for manual confirmation |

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

## Automatic URL-first scan

The main interface has one field: paste a casino homepage URL or a direct slot URL. The app automatically:

1. Normalises the submitted URL to its registrable root domain. A path such as `/slots/game-name` does not cause the review search to target the slot path.
2. Reads the page title, Open Graph and standard HTML metadata, Schema.org JSON-LD, visible licence text, and provider clues in script/iframe resource URLs.
3. Matches the root domain against the automatically refreshed UKGC public-register snapshot.
4. Queries RDAP for domain registration and nameserver signals.
5. Searches first-page Google results through the public Jina Reader service for established review/community sources such as Trustpilot, AskGamblers, Casino Guru, LCB, CasinoMeister, Casino.org and Reddit.
6. Displays each stage as it runs and attaches source links to the resulting evidence.

**Privacy note:** when page reading or search uses Jina Reader, the relevant URL/search request is sent to that third-party service. Do not submit private, authenticated or sensitive URLs.

**Trust boundary:** page metadata and provider script hostnames are publisher-side clues. They are not authenticated provider APIs, signed game binaries or proof of licensing. Some games only appear after login or inside protected cross-origin frames, so automatic game detection can be incomplete.

## Weighted trust score

Every scan shows a 0–100 evidence score. The current implementation starts from a neutral baseline of 25 and applies capped signal weights:

| Evidence | Score impact |
|---|---:|
| Exact root-domain hit in an official operator register | +48 |
| Active licensee, licence and domain match | +22 |
| Exact game/provider catalogue match | +18 |
| Independent test certificate reference | +10 |
| RDAP record | +4 |
| HTTPS | +2 |
| Recognised review/community platform in search results | +4 per source, capped at +20 |
| Possible lookalike domain | -18 |
| Recently registered domain | -5 |
| Licence/provider/legal-identity conflicts or official warnings | Severity-weighted negative score, up to -100 |


| Signal | Weighting principle |
|---|---|
| Active regulator record matching the exact root domain | Very high positive weight |
| Legal licensee, licence number and permitted casino activity match | Very high positive weight |
| Published game/provider catalogue match or independent test certificate | High positive weight |
| Presence across established review/community platforms | Limited supporting weight, capped |
| RDAP record and long-standing domain | Small supporting weight |
| HTTPS | Tiny supporting weight; encryption is not legitimacy |
| New domain, lookalike or hard identity conflicts | Negative weight according to severity |
| Missing data or a blocked page | Neutral; it does not prove fraud |

### Verdicts

| Verdict | Meaning |
|---|---|
| **Real** | A current official regulator record matches the exact root domain and licence conditions, with a high evidence score. This is not a guarantee of fair play or operator honesty. |
| **Suspicious** | A strong conflict or an exact official regulator warning was found. |
| **Unverified** | Evidence is missing, stale or inconclusive. This does not mean Fake. |

The score is not a probability that a casino is honest. Review-site presence can be manipulated, and search results are not a regulator record. A positive match does not certify the live game binary. The app will not label a casino Fake merely because a registry, review source or page reader returned no data.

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
