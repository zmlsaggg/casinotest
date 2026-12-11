# Slot Verifier

A browser-only evidence checker for online casino domains and slot-game provenance. There is **no backend, database, proxy, or account system**. User input and imported datasets remain in the browser.

## Checks implemented
- URL parsing, HTTPS, embedded credentials, IDN/Punycode and hostname warnings.
- Public RDAP domain lookup through `https://rdap.org` for registration events and nameservers. Availability depends on network/CORS and registry responses.
- Importable JSON snapshots for regulator operator records and official provider game catalogues.
- Exact operator/domain and game/provider matching with explainable Verified, Suspicious and Unverified outcomes.
- Evidence links, dataset snapshot date, and explicit handling of missing/inconclusive records.
- Unit tests for matching, mismatches, missing data and malformed imports.

## Important limits
The app does not scrape or execute casino pages. Browser same-origin/CORS rules prevent reliable inspection of arbitrary third-party page contents. RDAP is domain-registration data, **not a casino licence check**. No regulator or provider dataset is bundled as authoritative in this version: import a dataset assembled from primary sources and preserve each record's source URL and snapshot date.

A missing operator/game in an imported dataset is not proof of fraud. A `Verified` result means the imported records match the entered claims; it does not certify the casino or guarantee that the live game binary is authentic. Always open primary source links and check freshness. Never import untrusted datasets as authoritative.

## Dataset format
See [src/verification-schema.example.json](src/verification-schema.example.json). The JSON object must contain `operators` and `games` arrays. Operator records require name, domains, licence number, regulator, status (`active`, `suspended`, `revoked`, `unknown`) and source URL. Game records require exact title, provider and official source URL.

## Development
Requires Node.js 20+.
```bash
npm install
npm run dev
npm run typecheck
npm test
npm run build
```
CI runs all four quality gates. npm caching is disabled until a lockfile is committed, preventing the previous setup-node missing-lockfile failure.
