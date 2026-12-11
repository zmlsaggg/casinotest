# Slot Verifier

A TypeScript web app for checking the provenance of online slot games and the trust signals of the casinos hosting them.

## Current status

This is the initial MVP scaffold. The current checker performs **local URL hygiene checks only** (URL parsing, HTTPS presence, embedded credentials, and basic hostname warnings). It does not yet verify a casino licence, game-provider identity, or whether a game is an authentic provider build. The UI deliberately reports **Unverified** until evidence-backed checks exist.

## Product goals

- Accept a casino page URL or a direct slot URL.
- Identify the casino operator and the game/provider where possible.
- Cross-check public regulator registers and official provider game catalogs.
- Detect domain impersonation, copied game pages, and mismatched provider branding.
- Return one of three evidence-based verdicts: `Verified`, `Suspicious`, or `Unverified`.
- Show the sources and reasons behind every finding.

## Trust model

- **Verified**: sufficient authoritative evidence confirms the operator/domain and game/provider relationship.
- **Suspicious**: reliable evidence indicates impersonation, a mismatch, or a known warning.
- **Unverified**: evidence is missing, inconclusive, or unavailable.

Missing public records are not proof of fraud. HTTPS is not proof of legitimacy. The product must never turn an absence of evidence into a positive or negative claim.

## Development

Requirements: Node.js 20+.

```bash
npm install
npm run dev
npm run typecheck
npm run build
```

## Planned architecture

1. URL normalization and safe input validation.
2. Server-side URL inspection with SSRF protections (private/reserved IP blocking, redirect re-validation, response-size and timeout limits).
3. Casino/operator identity resolution.
4. Public regulator-source adapters, with source timestamps and evidence links.
5. Official game-provider catalog adapters and game identity matching.
6. Scoring and verdict engine with explainable evidence.
7. Optional browser extension using the same verification API.

## Data and API policy

Prefer public sources that work without user API keys. Each integration must document its terms, coverage, rate limits, and freshness. Do not scrape private areas, bypass access controls, or claim that a source is comprehensive when it is not.

## Security

Never fetch a user-supplied URL directly from a privileged server without strict SSRF defenses. Do not execute page scripts or download arbitrary assets as part of the initial verification flow.
