#!/usr/bin/env node
/** Validates the committed registry snapshot: shape, safety and freshness. */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const path = resolve(process.argv[2] ?? "public/data/registry.json");
const MIN_RECORDS = Number(process.env.MIN_RECORDS ?? 50);

let data;
try {
  data = JSON.parse(await readFile(path, "utf8"));
} catch (error) {
  const message = `registry snapshot missing or unreadable: ${error.message}`;
  if (process.env.STRICT_REGISTRY === "1") {
    console.error(`error: ${message}`);
    process.exit(1);
  }
  console.warn(`warn: ${message} — skipping validation (set STRICT_REGISTRY=1 to require a snapshot)`);
  process.exit(0);
}
const errors = [];
const warn = [];
const licences = Array.isArray(data.licences) ? data.licences : [];
const regulators = Array.isArray(data.regulators) ? data.regulators : [];
const warnings = Array.isArray(data.warnings) ? data.warnings : [];

if (data.version !== 2) errors.push(`version must be 2, found ${data.version}`);
if (licences.length < MIN_RECORDS) errors.push(`only ${licences.length} licence records (minimum ${MIN_RECORDS})`);
if (!regulators.length) errors.push("no regulator metadata");

const ids = new Set();
for (const [index, record] of licences.entries()) {
  const where = `licences[${index}]`;
  if (!record.licensee) errors.push(`${where}: missing licensee`);
  if (!record.regulator) errors.push(`${where}: missing regulator`);
  if (typeof record.sourceUrl !== "string" || !record.sourceUrl.startsWith("https://")) errors.push(`${where}: sourceUrl must be https`);
  if (!["active", "conditional", "expired", "adverse", "unknown"].includes(record.status)) errors.push(`${where}: invalid status ${record.status}`);
  if (!Array.isArray(record.domains)) errors.push(`${where}: domains must be an array`);
  if (ids.has(record.id)) errors.push(`${where}: duplicate id ${record.id}`);
  ids.add(record.id);
  for (const domain of record.domains ?? []) {
    if (typeof domain !== "string" || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) warn.push(`${where}: unusual domain ${domain}`);
  }
  if (record.expires && !/^\d{4}-\d{2}-\d{2}$/.test(record.expires)) errors.push(`${where}: expires must be YYYY-MM-DD (got ${record.expires})`);
}
for (const [index, warning] of warnings.entries()) {
  if (!warning.regulator || !warning.reason) errors.push(`warnings[${index}]: missing regulator/reason`);
  if (warning.sourceUrl && !String(warning.sourceUrl).startsWith("https://")) errors.push(`warnings[${index}]: sourceUrl must be https`);
}
for (const regulator of regulators) {
  if (!regulator.code || !regulator.name) errors.push(`regulator metadata incomplete: ${JSON.stringify(regulator).slice(0, 120)}`);
}
const generated = Date.parse(data.generatedAt ?? "");
if (!Number.isFinite(generated)) warn.push("generatedAt missing or invalid");
else if (Date.now() - generated > 14 * 86_400_000) warn.push(`snapshot is ${Math.round((Date.now() - generated) / 86_400_000)} days old`);

const withDomains = licences.filter((record) => (record.domains ?? []).length).length;
console.log(`registry: ${licences.length} licence records (${withDomains} with domains), ${warnings.length} warning records, ${regulators.length} regulators`);
for (const regulator of regulators) console.log(`  ${String(regulator.code).padEnd(18)} ${String(regulator.licenceCount ?? 0).padStart(6)}  ${regulator.status}`);
for (const message of warn.slice(0, 25)) console.warn(`warn: ${message}`);
if (warn.length > 25) console.warn(`warn: … ${warn.length - 25} more warnings`);
if (errors.length) {
  for (const message of errors.slice(0, 40)) console.error(`error: ${message}`);
  console.error(`validate-registry: ${errors.length} error(s)`);
  process.exit(1);
}
console.log("validate-registry: OK");
