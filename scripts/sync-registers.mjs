#!/usr/bin/env node
/**
 * Refreshes the registry snapshot consumed by the Slot Verifier app.
 *
 * Run order / failure policy:
 *  - each regulator sync is isolated; a regulator outage degrades coverage but
 *    never blocks the snapshot;
 *  - if a regulator fails and a previous snapshot exists, its last-known-good
 *    records are reused and the regulator is marked `partial`;
 *  - the dataset is validated before writing.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { syncUkgc } from "./sources/ukgc.mjs";
import { syncCga } from "./sources/cga.mjs";
import { syncSpelinspektionen } from "./sources/spelinspektionen.mjs";
import { syncGgl } from "./sources/ggl.mjs";
import { syncKansspelautoriteit } from "./sources/kansspelautoriteit.mjs";
import { syncKahnawake } from "./sources/kahnawake.mjs";
import { syncAlderney } from "./sources/alderney.mjs";
import { syncMgaUnauthorised } from "./sources/mga.mjs";
import { CURATED_LICENCES } from "./sources/certified-providers.mjs";

const OUTPUT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "public", "data", "registry.json");
const REPORT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "public", "data", "sync-report.json");
const ONLY = (process.env.REGISTRIES ?? "").split(",").map((value) => value.trim().toUpperCase()).filter(Boolean);

const SOURCES = [
  { code: "UKGC", run: syncUkgc, kind: "licences" },
  { code: "CGA", run: syncCga, kind: "licences" },
  { code: "SPELINSPEKTIONEN", run: syncSpelinspektionen, kind: "licences" },
  { code: "GGL", run: syncGgl, kind: "licences" },
  { code: "KSA", run: syncKansspelautoriteit, kind: "licences" },
  { code: "KGC", run: syncKahnawake, kind: "licences" },
  { code: "AGCC", run: syncAlderney, kind: "licences" },
  { code: "MGA", run: syncMgaUnauthorised, kind: "warnings" }
];

async function readPrevious() {
  try {
    return JSON.parse(await readFile(OUTPUT, "utf8"));
  } catch {
    return undefined;
  }
}

const sanitize = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

/** Regulator sites repeat rows across paginated views; keep the richest unique record. */
function dedupeRecords(records) {
  const best = new Map();
  for (const record of records) {
    const key = `${record.regulator}|${record.licensee.toLowerCase()}|${record.licenceNumber}|${record.licenceType ?? ""}|${record.domains.join(",")}`;
    const existing = best.get(key);
    if (!existing) { best.set(key, record); continue; }
    const score = (item) => (item.domains.length ? 4 : 0) + (item.expires ? 2 : 0) + (item.issued ? 1 : 0) + (item.licenceNumber ? 1 : 0);
    if (score(record) > score(existing)) best.set(key, record);
  }
  const usedIds = new Set();
  return [...best.values()].map((record) => {
    let id = record.id;
    let suffix = 2;
    while (usedIds.has(id)) id = `${record.id}#${suffix++}`;
    usedIds.add(id);
    return { ...record, id };
  });
}

function normalizeRecord(record) {
  return {
    id: sanitize(record.id),
    regulator: sanitize(record.regulator),
    regulatorName: sanitize(record.regulatorName),
    jurisdiction: sanitize(record.jurisdiction),
    licensee: sanitize(record.licensee),
    tradingNames: (record.tradingNames ?? []).map(sanitize).filter(Boolean),
    licenceNumber: sanitize(record.licenceNumber),
    licenceType: record.licenceType ? sanitize(record.licenceType) : undefined,
    activities: (record.activities ?? []).map(sanitize).filter(Boolean),
    status: record.status,
    statusDetail: record.statusDetail ? sanitize(record.statusDetail) : undefined,
    issued: record.issued,
    expires: record.expires,
    domains: [...new Set((record.domains ?? []).map((domain) => sanitize(domain).toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split(/[/?#]/)[0]).filter((domain) => domain.includes(".")))],
    sourceUrl: record.sourceUrl,
    checkedAt: record.checkedAt
  };
}

/**
 * Curaçao publishes licensee names but not domains in bulk. Resolve domains for
 * B2C licences through the CGA public verification page, with a persisted cache
 * so each licence is only queried once.
 */
async function resolveCgaDomains(records, cache) {
  const { cgaLicenceByNumber } = await import("./sources/cga.mjs");
  const MAX_LOOKUPS = Number(process.env.CGA_DOMAIN_LOOKUPS ?? 400);
  const deadline = Date.now() + Number(process.env.CGA_BUDGET_MS ?? 4 * 60_000);
  const fresh = records.filter((record) => record.regulator === "CGA" && record.licenceType === "B2C" && !record.domains.length).slice(0, MAX_LOOKUPS);
  let resolved = 0;
  const { mapSeries } = await import("./lib/http.mjs");
  await mapSeries(fresh, async (record) => {
    if (Date.now() > deadline) return;
    const cached = cache[record.licenceNumber];
    if (cached) {
      if (cached.domains?.length) record.domains = cached.domains;
      if (cached.status) record.statusDetail = `${record.statusDetail ?? ""}${record.statusDetail ? " " : ""}Certificate check: ${cached.status}.`.trim();
      return;
    }
    try {
      const result = await cgaLicenceByNumber(record.licenceNumber);
      if (!result) return;
      cache[record.licenceNumber] = { domains: result.domains ?? [], status: result.status, checkedAt: new Date().toISOString() };
      if (result.domains?.length) { record.domains = result.domains; resolved++; }
      if (result.status && /active/i.test(result.status) && record.status === "conditional") {
        record.statusDetail = `${record.statusDetail ?? ""} The CGA certificate page for this licence currently displays “${result.status}”.`.trim();
      }
    } catch { /* individual lookups may fail; keep the register record */ }
  }, 60);
  return resolved;
}

async function main() {
  const previous = await readPrevious();
  const cachePath = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".registry-cache", "cga-domains.json");
  let domainCache = {};
  try { domainCache = JSON.parse(await readFile(cachePath, "utf8")); } catch { /* first run */ }
  const previousLicences = previous?.licences ?? [];
  const previousWarnings = previous?.warnings ?? [];
  const licences = [];
  const warnings = [];
  const regulators = [];
  const report = { startedAt: new Date().toISOString(), sources: [] };

  for (const source of SOURCES) {
    if (ONLY.length && !ONLY.includes(source.code)) continue;
    const startedAt = Date.now();
    try {
      const result = await source.run();
      const records = (result.records ?? []).map(normalizeRecord).filter((record) => record.licensee && record.sourceUrl);
      if (source.kind === "warnings") {
        const entries = (result.warnings ?? []).filter((entry) => entry.domain);
        warnings.push(...entries);
        regulators.push({ ...result.info, licenceCount: 0, syncedAt: new Date().toISOString() });
        report.sources.push({ code: source.code, status: "ok", warnings: entries.length, ms: Date.now() - startedAt, debug: result.debug });
      } else {
        licences.push(...records);
        regulators.push({ ...result.info, licenceCount: records.length, syncedAt: new Date().toISOString() });
        const extra = [];
        if (result.enforcement?.length) {
          for (const entry of result.enforcement) {
            warnings.push({
              licenceNumber: entry.licenceNumber,
              licensee: entry.licensee,
              regulator: "CGA",
              regulatorName: "Curaçao Gaming Authority",
              reason: entry.reason,
              sourceUrl: entry.sourceUrl,
              date: entry.date
            });
          }
          extra.push(`${result.enforcement.length} enforcement records`);
        }
        report.sources.push({ code: source.code, status: "ok", records: records.length, ms: Date.now() - startedAt, extra, debug: result.debug });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`[sync] ${source.code} failed: ${message}`);
      report.sources.push({ code: source.code, status: "error", error: message, ms: Date.now() - startedAt, debug: error?.debug });
      const cached = previousLicences.filter((record) => record.regulator === source.code);
      if (source.kind === "licences" && cached.length) {
        licences.push(...cached);
        regulators.push({
          code: source.code,
          name: previous?.regulators?.find((regulator) => regulator.code === source.code)?.name ?? source.code,
          jurisdiction: previous?.regulators?.find((regulator) => regulator.code === source.code)?.jurisdiction ?? "—",
          coverage: previous?.regulators?.find((regulator) => regulator.code === source.code)?.coverage ?? "Cached records from the previous snapshot.",
          sourceUrl: previous?.regulators?.find((regulator) => regulator.code === source.code)?.sourceUrl ?? "https://github.com/zmlsaggg/casinotest",
          licenceCount: cached.length,
          status: "partial",
          note: `Live refresh failed (${message}); last-known-good snapshot reused.`
        });
      } else {
        regulators.push({
          code: source.code,
          name: source.code,
          jurisdiction: "—",
          coverage: "Unavailable in this snapshot.",
          sourceUrl: "https://github.com/zmlsaggg/casinotest",
          licenceCount: 0,
          status: "unavailable",
          note: message
        });
      }
    }
  }

  if (!ONLY.length || ONLY.includes("CGA")) {
    try {
      const resolved = await resolveCgaDomains(licences, domainCache);
      report.cgaDomainsResolved = resolved;
      await mkdir(dirname(cachePath), { recursive: true });
      await writeFile(cachePath, JSON.stringify(domainCache));
    } catch (error) {
      console.warn("[sync] CGA domain resolution failed:", error.message);
    }
  }

  const curated = CURATED_LICENCES.map(normalizeRecord);
  licences.push(...curated);
  const deduped = dedupeRecords(licences);
  licences.length = 0;
  licences.push(...deduped);

  // Regulator cards must describe the snapshot that ships, not the raw row count.
  // Dedupe folds repeated paginated views (and UKGC rows that repeat one licence
  // number across several activities), so a card left on its pre-dedupe count
  // advertised 4,513 UKGC records while the shipped file held 3,402 — which made
  // the header and the report disagree and made "records in scope" meaningless.
  for (const regulator of regulators) {
    const actual = licences.filter((record) => record.regulator === regulator.code).length;
    if (regulator.status === "synced" && actual !== regulator.licenceCount) {
      const rowsRead = regulator.licenceCount;
      regulator.licenceCount = actual;
      regulator.note = [regulator.note, `${rowsRead.toLocaleString("en")} register rows read; ${actual.toLocaleString("en")} unique licence records after merge.`]
        .filter(Boolean).join(" ");
    }
  }
  const declared = regulators.filter((regulator) => regulator.status === "synced").reduce((sum, regulator) => sum + regulator.licenceCount, 0);
  if (declared !== licences.length) {
    console.warn(`[sync] coverage mismatch: regulators declare ${declared}, snapshot holds ${licences.length}`);
  }
  if (!regulators.some((regulator) => regulator.code === "CERTIFIED")) {
    regulators.push({
      code: "CERTIFIED",
      name: "Certified test labs & ADR bodies (CGA)",
      jurisdiction: "CW",
      coverage: "Approved independent test laboratories and alternative dispute resolution providers published by the Curaçao Gaming Authority.",
      sourceUrl: "https://cga.cw/en/133i348441001",
      licenceCount: 0,
      status: "manual"
    });
  }
  // Enforcement records already in the snapshot are carried forward; they describe
  // historic licence actions and stay relevant even if a newer register omits them.
  if (!ONLY.length) {
    warnings.push(...previousWarnings.filter((warning) => !warnings.some((entry) =>
      (warning.licenceNumber && entry.licenceNumber === warning.licenceNumber) ||
      (warning.domain && entry.domain === warning.domain && warning.regulator === entry.regulator))));
  }

  const dataset = {
    version: 2,
    generatedAt: new Date().toISOString(),
    licenceCount: licences.length,
    warningCount: warnings.length,
    regulators: regulators.sort((a, b) => (b.licenceCount ?? 0) - (a.licenceCount ?? 0)),
    licences,
    warnings
  };
  await mkdir(dirname(OUTPUT), { recursive: true });
  await writeFile(OUTPUT, JSON.stringify(dataset));
  report.finishedAt = new Date().toISOString();
  report.licenceCount = licences.length;
  report.warningCount = warnings.length;
  await writeFile(REPORT, JSON.stringify(report, null, 2));

  const size = (JSON.stringify(dataset).length / 1024 / 1024).toFixed(2);
  console.log(`[sync] wrote ${OUTPUT} — ${licences.length} licence records, ${warnings.length} warning records, ${regulators.length} regulators (${size} MB)`);
  for (const regulator of regulators) console.log(`[sync]   ${regulator.code.padEnd(16)} ${String(regulator.licenceCount).padStart(6)} records  ${regulator.status}`);
  if (!licences.length) process.exitCode = 1;
}

main().catch((error) => {
  console.error("[sync] fatal:", error);
  process.exit(1);
});
