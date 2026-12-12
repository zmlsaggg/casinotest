/**
 * Live scan smoke test — runs the real pipeline against the real internet.
 *
 * Skipped unless `LIVE_SCAN=1`, because it depends on third-party availability:
 * CI runs it deliberately (see .github/workflows/live-scan.yml), and a local
 * `npm test` stays hermetic.
 *
 * The point is to prove the **no-backend** path works: no relay, no Supabase, no
 * server of any kind. DNS comes from Google's CORS resolver, RDAP from the
 * registry, page text and ratings through the public reader, and the verdict must
 * still separate a licensed operator from a clone.
 */
import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { runScan } from "./verify";
import type { RegistryDataset } from "./registry";

// Everything the scan learned is written out, pass or fail: the workflow keeps it
// as an artifact, so a red run explains itself instead of needing logs.
const findings: Array<{ label: string; ok: boolean; detail: string }> = [];
function record(label: string, ok: boolean, detail: string) {
  findings.push({ label, ok, detail });
}
function flush() {
  try {
    writeFileSync("live-scan-report.json", JSON.stringify({ generatedAt: new Date().toISOString(), findings }, null, 2));
  } catch {
    // Artifact writing must never be the reason a test fails.
  }
}
import registryJson from "../public/data/registry.json?raw";

// `process` is not typed in the app tsconfig (the app is browser-only), so reach
// it through globalThis with a narrow cast.
const env = (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
const live = env.LIVE_SCAN === "1";
const registry = live ? (JSON.parse(registryJson) as RegistryDataset) : undefined;

describe.skipIf(!live)("live scan with no relay", () => {
  it("collects DNS and registration data straight from the browser-safe APIs", async () => {
    const report = await runScan({ url: "https://stake.com", registry, readPage: false, useRelay: false });
    const dns = report.checks.find((check) => check.id === "dns");
    const rdap = report.checks.find((check) => check.id === "rdap");
    record("dns", (dns?.evidence.length ?? 0) > 0, JSON.stringify(dns?.evidence));
    record("rdap", rdap?.evidence.some((item) => item.id === "rdap.created") === true, JSON.stringify(rdap?.evidence));
    // A red run should still leave its evidence behind.
    try {
      expect(rdap?.evidence.some((item) => item.id === "rdap.created")).toBe(true);
    } finally {
      flush();
    }
    // The check must have answered, not fallen back to "unavailable".
    expect(dns?.evidence.some((item) => /unavailable/i.test(item.label))).toBe(false);
    expect(dns?.evidence.length).toBeGreaterThan(0);
    expect(rdap?.evidence.some((item) => item.id === "rdap.created")).toBe(true);
  }, 60_000);

  it("still resolves a licensed operator to a licensed verdict", async () => {
    const report = await runScan({ url: "https://stake.com", registry, useRelay: false });
    record("verdict:stake", true, `${report.verdict} ${report.score} licences=${report.licenceMatches.length}`);
    record("checks:stake", true, JSON.stringify(report.checks.map((c) => ({ id: c.id, status: c.status, ev: c.evidence.map((e) => e.label) }))));
    flush();
    expect(report.verdict === "real" || report.verdict === "caution").toBe(true);
    expect(report.licenceMatches.length).toBeGreaterThan(0);
  }, 90_000);

  it("reads a page licence claim through the public reader", async () => {
    const report = await runScan({ url: "https://stake.com", registry, useRelay: false });
    record("page:stake", Boolean(report.page?.title ?? report.page?.text), `title=${report.page?.title ?? "-"} text=${(report.page?.text ?? "").length}`);
    flush();
    // The reader path gives us title/text even though stake.com sends no CORS.
    expect(report.page?.title ?? report.page?.text ?? "").toBeTruthy();
    // And the title is content, not the reader's own "Title:" metadata label.
    expect(report.page?.title ?? "").not.toMatch(/^(?:Title|URL Source|Markdown Content):/i);
  }, 90_000);

  it("flags a clone domain end to end without any backend", async () => {
    const report = await runScan({ url: "https://hotskins31.ai/", registry, useRelay: false });
    const profile = report.checks.find((check) => check.id === "profile");
    record("verdict:hotskins31", true, `${report.verdict} ${report.score} profile=${JSON.stringify(profile?.evidence)}`);
    flush();
    // The clone profile is the whole point of the no-backend build: every fact it
    // reads (DNS, RDAP, page text, catalogue, reviews) is available without a relay.
    expect(profile?.evidence.some((item) => item.id === "profile.clone" || item.id === "profile.thin")).toBe(true);
    expect(report.verdict).toBe("fake");
  }, 120_000);
});
