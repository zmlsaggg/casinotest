# Slot Verifier

A browser-only evidence checker for online casino domains and slot-game provenance. There is **no backend, database, proxy, or account system**. User input and imported datasets remain in the browser.

## Evidence model

The verifier prioritises evidence that can be independently checked, not visual polish or a casino's own claims:

1. **Regulator-owned records:** compare the exact hostname, legal licensee, trading name, licence number, active status, jurisdiction and permitted activity. A licence for a company or brand does not automatically cover every domain or product.
2. **Regulator warning lists:** check whether the exact domain appears in an official unauthorised-URL or impersonation notice. A positive hit is a strong adverse signal; absence from a warning list is not proof of legitimacy.
3. **Lookalike domains:** compare the submitted hostname with known official domains in the imported register. Similarity is a warning requiring manual review, not a standalone fraud verdict.
4. **Game identity:** compare the exact title and provider. Where primary evidence is available, also compare software version, digital signature, test certificate reference and theoretical RTP.
5. **Domain registration:** RDAP may provide registration date and nameservers. A very new domain is only a weak signal; RDAP is not a licence or ownership check.
6. **Freshness:** a positive result requires a dated imported snapshot no older than 180 days. Refresh the data from the regulator/provider before relying on it.

The verdict is deliberately conservative:
- **Verified** means the available current imported primary records match the entered claims. It is not a guarantee of operator honesty or a live binary attestation.
- **Suspicious** means a strong conflict or an official regulator warning was found.
- **Unverified** means evidence is missing, stale or inconclusive. Missing data does not prove fraud.

## Implemented checks

- URL parsing, HTTPS, embedded credentials, IDN/Punycode and hostname warnings.
- Public RDAP lookup through `https://rdap.org` for registration events and nameservers (network/CORS permitting).
- Importable JSON snapshots for operator licences, exact domains, trading names, permitted activities, provider catalogues, game build metadata and regulator warning lists.
- Exact domain/legal entity/licence/scope checks, provider/version/signature comparisons and fuzzy lookalike-domain warnings.
- HTTPS-only source URL validation, source links, dataset snapshot date and unit tests.

## Important limits

The app does not scrape or execute casino pages. Browser same-origin/CORS rules prevent reliable inspection of arbitrary third-party page contents. The UKGC CSV register can be imported locally. Sweden's Spelinspektionen and Malta's MGA are linked as direct live manual lookups; their interactive portals are not scraped or mirrored by this browser-only app.

A provider catalogue match does not cryptographically authenticate the game currently running in a casino iframe. A digital-signature check is only meaningful when the regulator/provider publishes a trusted reference signature for the exact build. A test certificate reference is evidence of a reported test, not a live check that the current casino is serving that binary.


## Sweden and Malta regulator lookups

The interface links directly to the primary regulator services:

- **Sweden — Spelinspektionen:** [official licence register](https://www2.spelinspektionen.se/licens-o-tillstand/licensregister/). The authority states that the register contains all operators with valid licences or permits and, for online gambling/betting licensees, their gaming-site URLs.
- **Malta — Malta Gaming Authority (MGA):** [Licensee Register](https://mgalicenseeregister.mga.org.mt/), [URL Checker](https://mgaurlchecker.mga.org.mt/) and [Unauthorised URLs](https://www.mga.org.mt/player-hub/unauthorised-urls/). The MGA says its register supports lookup by licensee name, authorisation status, URL and gaming service; the URL checker is a separate interactive service.

These regulator sites are dynamic interactive applications. The app opens them directly for manual confirmation instead of scraping them, proxying requests, or pretending a cross-origin response is available. The manual lookup does not import records or automatically upgrade a verdict. Compare the exact legal entity, current status, permitted service and submitted domain. Use the MGA unauthorised-URL notices as adverse evidence where applicable.

## GitHub Pages deployment

GitHub Pages is deployed from the Vite production build, not from the uncompiled TypeScript source. The Pages workflow runs `npm install`, `npm run build`, then publishes `dist/`. Vite uses a relative asset base so the app works under the project URL path (`/<repository>/`).

## Automatic page metadata extraction

When a casino or game URL is submitted, the scanner now attempts to prefill the casino/operator, legal entity, disclosed licence number, slot title and provider fields from the page's Open Graph metadata, HTML title/description, Schema.org JSON-LD and visible licence disclosures. If direct browser access is blocked by the site's CORS policy, it can fall back to the public Jina Reader endpoint. In that fallback, the submitted URL is sent to Jina Reader; users should avoid submitting private or authenticated URLs. The UI identifies the extraction method and asks users to review detected values.

This is convenience-only extraction. Casino pages control their own metadata and can publish false brand/provider claims. Extracted values are never treated as regulator evidence and never upgrade a verdict by themselves. Many casino pages render game details only after login or inside cross-origin iframes, so automatic extraction may return partial results. The manual fields remain available for correction.

## Dataset format

See [src/verification-schema.example.json](src/verification-schema.example.json). Operator records support legal name, trading names, exact domains, licence status, jurisdiction and permitted activities. Game records can include software version, certificate reference, test house, digital signature and RTP. `deniedUrls` stores official regulator warnings with a source URL.


## UK Gambling Commission CSV import

The scanner can import the four official business-register CSV exports directly in the browser:

1. Open the [UKGC business-register download page](https://www.gamblingcommission.gov.uk/public-register/businesses/download).
2. Download the four CSV files: businesses, licences, domain names and trading names.
3. Read the register's own **Last updated** date from the [business register page](https://www.gamblingcommission.gov.uk/public-register/businesses) and enter that date in the scanner.
4. Select all four CSV files together using **Import 4 UKGC CSVs**.

The importer joins rows by the regulator's account number, keeps active domains and trading names, and creates one operator record per licence. It processes the selected files in memory in the browser; it does not upload them, persist them, or bundle a copy of the register in this repository. The import contains no slot-provider catalogue or unauthorised-URL warning list, so game checks still require a separate primary-source dataset and the overall result remains Unverified until the required evidence is present.

**Coverage is limited to the UKGC business register for Great Britain.** It is not a worldwide casino directory and does not establish licensing in other jurisdictions. The register describes domains and trading names as supplied by licensees; the Commission notes that it cannot guarantee third-party supplied details. Review the [UKGC terms of use](https://www.gamblingcommission.gov.uk/terms-of-use) before copying, publishing or redistributing register material. This importer is a local user-initiated check, not a republication service.

## Research references

- UK Gambling Commission player guidance: https://www.gamblingcommission.gov.uk/public-and-players/guide/what-to-look-at-before-you-gamble
- MGA notices on impersonating licensed operators and unauthorised URLs: https://www.mga.org.mt/the-mga-publishes-notice-on-websites-impersonating-licensed-operators/
- UKGC testing strategy (game details, RTP, software number, digital signature and test-house report): https://www.gamblingcommission.gov.uk/strategy/testing-strategy-for-compliance-with-remote-gambling-and-software-technical/3-procedure-for-testing
- UKGC RNG and game outcome standards: https://www.gamblingcommission.gov.uk/strategy/remote-gambling-and-software-technical-standards/rts-7-generation-of-random-outcomes

## Development

Requires Node.js 20+.
```bash
npm install
npm run dev
npm run typecheck
npm test
npm run build
```
