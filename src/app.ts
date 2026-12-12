import "./style.css";
import { EMPTY_REGISTRY, normalizeHost, registrableDomain, validateRegistry, type RegistryDataset, type RegistryIndex, buildIndex, type LicenceRecord, evaluateStatus } from "./registry";
import { runScan, SCAN_CHECK_IDS, type ScanReport, type ScanVerdict } from "./verify";
import { gameTitle } from "./slots";
import type { CheckResult, CheckState } from "./checks";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("App root element #app was not found.");

 // Detect a newly deployed build and refresh the open tab without requiring users
 // to clear browser storage or cache. The version endpoint is fetched uncached.
declare const __APP_BUILD_ID__: string;
const APP_BUILD_ID = __APP_BUILD_ID__;
const VERSION_URL = new URL("./version.json", document.baseURI);
let refreshInProgress = false;
async function checkForNewBuild() {
  if (refreshInProgress || document.visibilityState !== "visible") return;
  try {
    const url = new URL(VERSION_URL);
    url.searchParams.set("_", String(Date.now()));
    const response = await fetch(url, { cache: "no-store", headers: { Accept: "application/json" } });
    if (!response.ok) return;
    const version = await response.json() as { build?: string };
    if (version.build && version.build !== APP_BUILD_ID) {
      refreshInProgress = true;
      location.reload();
    }
  } catch {
    // Offline or a transient Pages/CDN error: retry on the next interval.
  }
}
window.setInterval(checkForNewBuild, 45_000);
document.addEventListener("visibilitychange", checkForNewBuild);

const REGISTRY_URL = new URL("data/registry.json", document.baseURI).toString();
const REVIEWS_URL = new URL("data/reviews.json", document.baseURI).toString();
const CATALOG_URL = new URL("data/catalog.json", document.baseURI).toString();

let registry: RegistryDataset = EMPTY_REGISTRY;
let index: RegistryIndex = buildIndex(EMPTY_REGISTRY);
let registryStatus = "Loading regulator registries…";

app.innerHTML = `
  <div class="ambient ambient-one" aria-hidden="true"></div>
  <div class="ambient ambient-two" aria-hidden="true"></div>
  <main class="shell">
    <header class="topbar">
      <a class="brand" href="./" aria-label="Slot Verifier home">
        <span class="brand-mark"><img src="./slot-verifier-icon.svg" alt="" width="39" height="39" /></span>
        <span class="brand-name">slot<span>verifier</span></span>
      </a>
      <nav class="nav-links" aria-label="Main navigation">
        <a href="#coverage">Coverage</a><a href="#method">How it works</a><a href="#signals">Checks</a>
      </nav>
      <span class="top-note"><i></i> <span id="regulator-count">Loading registers</span></span>
    </header>

    <section class="hero">
      <div class="hero-copy">
        <h1>Know what’s behind the <em>spin.</em></h1>
        <p class="hero-lede">Paste any casino or slot URL — we check it against <strong id="hero-records">thousands</strong> official licence records, warning lists, reviews and network evidence.</p>
      </div>

      <section class="scanner-card glass reveal" aria-labelledby="scan-title">
        <span class="card-glow" aria-hidden="true"></span>
        <div class="scanner-top">
          <div><span class="card-kicker">NEW SCAN</span><h2 id="scan-title">Check a casino or slot</h2></div>
          <span class="live-pill"><i></i> READY</span>
        </div>
        <form id="check-form" class="check-form">
          <label class="field-label" for="slot-url">WEBSITE OR GAME URL</label>
          <div class="url-field">
            <span class="url-icon">↗</span>
            <input id="slot-url" name="url" type="text" inputmode="url" autocomplete="url" placeholder="https://casino.example/slots/…" required />
            <span class="secure-mark">⌑</span>
          </div>
          <button class="scan-button" type="submit"><span>Run verification</span><b>↗</b></button>
          <div class="example-scans" aria-label="Example scans">
            <span>Try:</span>
            <button type="button" class="example-chip" data-url="https://stake.com">stake.com</button>
            <button type="button" class="example-chip" data-url="https://betmgm.nl">betmgm.nl</button>
            <button type="button" class="example-chip" data-url="https://bet365.com">bet365.com</button>
            <button type="button" class="example-chip" data-url="https://unknown-brand-xyz.com">unknown domain</button>
          </div>
          <p id="metadata-status" class="metadata-status" aria-live="polite"></p>
          <div id="recent-scans" class="recent-scans hidden" aria-label="Recent scans in this browser"></div>
        </form>
        <details class="data-tools" id="data-tools">
          <summary>Registers &amp; data <span id="coverage-summary">LOADING</span></summary>
          <div class="dataset-panel">
            <div class="dataset-icon">◫</div>
            <div class="dataset-copy"><strong>Official regulator snapshots</strong><span id="dataset-status">Loading…</span></div>
          </div>
          <div id="regulator-list" class="regulator-list"></div>
          <div class="dataset-source-actions">
            <label class="import-button" for="dataset-file">Import custom JSON</label>
            <input id="dataset-file" type="file" accept=".json,application/json" hidden />
            <a href="#coverage">Coverage details ↗</a>
          </div>
          <details class="source-help"><summary>Import notes</summary><p>Custom JSON in the v2 registry format replaces the loaded snapshot for this browser session only. Records must carry an HTTPS source URL; validation rejects unsafe data.</p></details>
        </details>
        <section id="result" class="result hidden" aria-live="polite"></section>
        <div class="hero-proof compact">
          <span><b class="proof-icon">✓</b> No account</span>
          <span><b class="proof-icon">⌁</b> Runs in your browser</span>
          <span><b class="proof-icon">↗</b> Every claim sourced</span>
          <span><b class="proof-icon">◈</b> Nothing stored</span>
        </div>
      </section>
    </section>

    <section id="coverage" class="coverage glass reveal">
      <div class="section-heading">
        <div><span class="card-kicker">REGULATOR COVERAGE</span><h2>What the registers actually contain.</h2></div>
        <p class="section-note" id="coverage-updated">Synced automatically from primary sources.</p>
      </div>
      <div id="coverage-grid" class="coverage-grid"></div>
      <div class="coverage-actions" id="coverage-actions"></div>
      <details class="source-help"><summary>How coverage is refreshed</summary><p>A scheduled job downloads the public registers, normalises them into a single snapshot and validates it before committing. If a regulator is unreachable, the previous snapshot for that regulator is kept and marked partial. Registers that only publish interactive portals are linked directly and are not mirrored.</p></details>
    </section>

    <section class="trust-strip glass reveal" id="method">
      <div class="trust-heading"><span class="card-kicker">THE VERIFICATION MODEL</span><h2>Evidence over appearance.</h2></div>
      <div class="trust-step"><span>01</span><div><strong>Identity</strong><p>Exact domain, licence number and legal entity against official registers.</p></div></div>
      <div class="trust-step"><span>02</span><div><strong>Warnings</strong><p>Enforcement notices, unauthorised-URL lists and lookalike patterns.</p></div></div>
      <div class="trust-step"><span>03</span><div><strong>Network</strong><p>DNS, RDAP, certificate history, popularity and independent coverage.</p></div></div>
    </section>

    <section class="signals-section" id="signals">
      <div class="section-heading"><div><span class="card-kicker">WHAT WE CHECK</span><h2>Small details. Big difference.</h2></div></div>
      <div class="feature-grid">
        <article class="feature-card glass reveal"><span class="feature-number">01 / LICENCE</span><div class="feature-symbol">◇</div><h3>Exact-domain register match</h3><p>Domain, licence number and legal entity are matched separately, with the register status evaluated against the stated expiry.</p></article>
        <article class="feature-card glass reveal"><span class="feature-number">02 / WARNINGS</span><div class="feature-symbol">⚠</div><h3>Enforcement &amp; lookalikes</h3><p>Regulator warning lists, revoked licences, parked domains and character-substitution imitations of licensed brands.</p></article>
        <article class="feature-card glass reveal"><span class="feature-number">03 / CONTEXT</span><div class="feature-symbol">⌘</div><h3>Independent context</h3><p>RDAP age, certificate history, Tranco popularity, review coverage and page-level claims — each weighted on its own.</p></article>
      </div>
    </section>

    <footer class="site-footer">
      <div class="footer-main">
        <a class="brand footer-brand" href="./"><span class="brand-mark"><img src="./slot-verifier-icon.svg" alt="" width="39" height="39" /></span><span class="brand-name">slot<span>verifier</span></span></a>
        <div class="footer-links"><a href="#method">Method</a><a href="#signals">Checks</a><a href="https://github.com/zmlsaggg" target="_blank" rel="noopener noreferrer">GitHub ↗</a><a href="https://github.com/zmlsaggg/casinotest" target="_blank" rel="noopener noreferrer">Source code ↗</a></div>
      </div>
      <div class="footer-info">
        <details><summary>About this project</summary><p>Slot Verifier is an independent, browser-based due-diligence tool for casino domains. It compares a submitted domain with official regulator snapshots, warning lists and public network signals. Scores describe evidence, not honesty.</p></details>
        <details><summary>Evidence &amp; limitations</summary><p>A missing register record is not proof of fraud: many markets do not publish machine-readable registers and several regulators publish only interactive portals. Licence matches and warning records are copied from primary sources; always open the linked source. HTTPS, popularity and review coverage are supporting signals only.</p></details>
        <details><summary>Privacy</summary><p>Regulator snapshots load as static files. Page text, RDAP, web-archive, threat-feed and review requests go only to those public services and are never stored by this app. Custom imports stay in this browser session.</p></details>
      </div>
      <div class="footer-bottom"><span>Evidence-led. Never trust a badge alone.</span><span>© <span id="year"></span> Slot Verifier</span></div>
    </footer>
  </main>`;
document.querySelector("#year")!.textContent = String(new Date().getFullYear());

const form = document.querySelector<HTMLFormElement>("#check-form")!;
const input = document.querySelector<HTMLInputElement>("#slot-url")!;

for (const chip of document.querySelectorAll<HTMLButtonElement>(".example-chip")) {
  chip.addEventListener("click", () => {
    input.value = chip.dataset.url ?? "";
    form.requestSubmit();
  });
}
const result = document.querySelector<HTMLElement>("#result")!;
renderRecent();

/**
 * Lower sections fade up as they enter the viewport. Sections already on screen
 * at load are marked immediately so the page never looks blank on a slow phone.
 */
const revealTargets = [...document.querySelectorAll<HTMLElement>(".coverage, .trust-strip, .feature-grid, .footer-main")];
for (const target of revealTargets) target.classList.add("reveal-on-scroll");
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("is-visible");
      observer.unobserve(entry.target);
    }
  }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
  for (const target of revealTargets) {
    const box = target.getBoundingClientRect();
    if (box.top < window.innerHeight * 0.92) target.classList.add("is-visible");
    else observer.observe(target);
  }
} else {
  for (const target of revealTargets) target.classList.add("is-visible");
}

/** Pointer-tracking glow on the scanner card; a small thing that reads as "alive". */
const scannerCard = document.querySelector<HTMLElement>(".scanner-card");
if (scannerCard && window.matchMedia("(hover: hover)").matches) {
  scannerCard.addEventListener("pointermove", (event) => {
    const box = scannerCard.getBoundingClientRect();
    scannerCard.style.setProperty("--pointer-x", `${((event.clientX - box.left) / box.width) * 100}%`);
    scannerCard.style.setProperty("--pointer-y", `${((event.clientY - box.top) / box.height) * 100}%`);
  });
}
const metadataStatus = document.querySelector<HTMLElement>("#metadata-status")!;
const datasetStatus = document.querySelector<HTMLElement>("#dataset-status")!;
const coverageGrid = document.querySelector<HTMLElement>("#coverage-grid")!;
const coverageActions = document.querySelector<HTMLElement>("#coverage-actions")!;
const coverageSummary = document.querySelector<HTMLElement>("#coverage-summary")!;
const coverageUpdated = document.querySelector<HTMLElement>("#coverage-updated")!;
const regulatorList = document.querySelector<HTMLElement>("#regulator-list")!;
const regulatorCount = document.querySelector<HTMLElement>("#regulator-count")!;
const heroRecords = document.querySelector<HTMLElement>("#hero-records")!;

const DIRECT_PORTALS = [
  { code: "MGA", name: "Malta Gaming Authority", url: "https://mgalicenseeregister.mga.org.mt/", note: "Interactive licensee register and licence seals" },
  { code: "MGA", name: "MGA URL checker", url: "https://mgaurlchecker.mga.org.mt/", note: "Check whether a URL belongs to an MGA licensee" },
  { code: "KSA", name: "Kansspelwijzer (KSA)", url: "https://kanspelautoriteit.nl/kansspelwijzer/", note: "Dutch register of licensed providers" },
  { code: "KGC", name: "Kahnawà:ke Gaming Commission", url: "https://gamingcommission.ca/land-based-gaming/licensees/", note: "Kahnawà:ke licensees (land-based)" },
  { code: "IOM", name: "Isle of Man GSC", url: "https://www.iomgambling.com/licensing/licence-holders/", note: "Isle of Man licence holders" },
  { code: "GI", name: "Gibraltar Licensing Authority", url: "https://www.gibraltar.gov.gi/gambling", note: "Gibraltar gambling licensees" },
  { code: "IN", name: "GRAI (Ireland)", url: "https://www.grai.ie/", note: "Irish gambling regulatory authority" },
  { code: "SE", name: "Spelinspektionen", url: "https://www.spelinspektionen.se/licens-o-tillstand/licensregister/", note: "Swedish licence register (all valid licences)" }
];

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[character]!));
}
function safeUrl(value?: string): string | undefined {
  if (!value) return undefined;
  try { const url = new URL(value); return url.protocol === "https:" ? url.toString() : undefined; } catch { return undefined; }
}

function renderCoverage() {
  const total = registry.licences.length;
  const withDomains = registry.licences.filter((licence) => licence.domains.length).length;
  const synced = registry.regulators.filter((regulator) => (regulator.status === "synced" || regulator.status === "partial") && regulator.licenceCount > 0);
  const advisory = registry.regulators.filter((regulator) => regulator.status === "manual" || (regulator.status !== "unavailable" && regulator.licenceCount === 0));
  const warnings = registry.warnings.length;
  document.querySelector("#hero-records")!.textContent = total.toLocaleString("en");
  regulatorCount.textContent = `${synced.length} registers · ${total.toLocaleString("en")} records`;
  // Only registers that contributed records are counted as "registers" in the UI;
  // warning lists and manual portals are named separately, so the number the user
  // reads against the licence count is the one that actually produced those records.
  coverageSummary.textContent = `${synced.length} REGISTERS · ${total.toLocaleString("en")} RECORDS`;
  const failed = registry.regulators.filter((regulator) => regulator.status === "unavailable");
  const partial = registry.regulators.filter((regulator) => regulator.status === "partial");
  const health = failed.length
    ? ` · ${failed.length} register${failed.length === 1 ? "" : "s"} unavailable (${failed.map((regulator) => regulator.code).join(", ")})`
    : partial.length
      ? ` · ${partial.length} register${partial.length === 1 ? "" : "s"} partial (${partial.map((regulator) => regulator.code).join(", ")})`
      : " · all registers healthy";
  datasetStatus.textContent = `${total.toLocaleString("en")} licence records from ${synced.length} registers (${withDomains.toLocaleString("en")} with domains) · ${warnings.toLocaleString("en")} warning records${advisory.length ? ` · ${advisory.length} advisory source${advisory.length === 1 ? "" : "s"}` : ""}${registry.generatedAt ? ` · snapshot ${registry.generatedAt.slice(0, 10)}` : ""}${health}`;
  datasetStatus.classList.add("loaded");
  datasetStatus.classList.toggle("degraded", failed.length > 0 || partial.length > 0);
  coverageUpdated.textContent = registry.generatedAt ? `Snapshot generated ${new Date(registry.generatedAt).toLocaleString()}. Registers refresh on a daily schedule.` : "Snapshot date unavailable.";
  const cards = registry.regulators.map((regulator) => `
    <article class="coverage-card glass">
      <div class="coverage-head"><strong>${escapeHtml(regulator.name)}</strong><span class="coverage-badge ${regulator.status}">${regulator.status.toUpperCase()}</span></div>
      <p class="coverage-jurisdiction">${escapeHtml(regulator.jurisdiction)} · ${regulator.licenceCount.toLocaleString("en")} ${regulator.code === "MGA" ? "warning records" : "licence records"}</p>
      <p class="coverage-note">${escapeHtml(regulator.note ?? regulator.coverage)}</p>
      <a href="${safeUrl(regulator.sourceUrl) ?? "#"}" target="_blank" rel="noopener noreferrer">Open primary source ↗</a>
    </article>`).join("");
  coverageGrid.innerHTML = cards;
  regulatorList.innerHTML = registry.regulators.map((regulator) => `
    <div class="regulator-row"><span>${escapeHtml(regulator.name)}</span><b>${regulator.licenceCount.toLocaleString("en")} · ${regulator.status.toUpperCase()}</b></div>`).join("");
  coverageActions.innerHTML = DIRECT_PORTALS.map((portal) => `
    <a class="portal-link" href="${portal.url}" target="_blank" rel="noopener noreferrer"><strong>${escapeHtml(portal.name)}</strong><span>${escapeHtml(portal.note)}</span><b>${escapeHtml(portal.code)}</b></a>`).join("");
}

async function loadRegistry() {
  try {
    const response = await fetch(REGISTRY_URL, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    registry = validateRegistry(await response.json());
    index = buildIndex(registry);
    registryStatus = `${registry.licences.length} licence records loaded`;
    if (!registry.licences.length) throw new Error("The registry snapshot is empty.");
  } catch (error) {
    registryStatus = "Regulator snapshot unavailable — live network checks will still run.";
    console.warn("Registry snapshot could not be loaded:", error);
  }
  renderCoverage();
}
const registryReady = loadRegistry();

/** Optional: public casino catalogue used only for brand discovery. */
let catalog: import("./checks").CatalogDataset | undefined;
const catalogReady = fetch(CATALOG_URL, { headers: { Accept: "application/json" } })
  .then(async (response) => {
    if (!response.ok) return;
    const data = await response.json() as import("./checks").CatalogDataset;
    if (data?.entries?.length) catalog = data;
  })
  .catch(() => undefined);

/** Optional: CI-collected review ratings. A missing file is not an error. */
let reviews: import("./reputation").ReviewDataset | undefined;
const reviewsReady = fetch(REVIEWS_URL, { headers: { Accept: "application/json" } })
  .then(async (response) => {
    if (!response.ok) return;
    const data = await response.json() as import("./reputation").ReviewDataset;
    if (data?.brands && Object.keys(data.brands).length) reviews = data;
  })
  .catch(() => undefined);

document.querySelector<HTMLInputElement>("#dataset-file")!.addEventListener("change", async (event) => {
  const picker = event.currentTarget as HTMLInputElement;
  const file = picker.files?.[0];
  if (!file) return;
  try {
    registry = validateRegistry(JSON.parse(await file.text()));
    index = buildIndex(registry);
    datasetStatus.textContent = `Custom dataset loaded: ${registry.licences.length} licence records · ${registry.warnings.length} warning records`;
    renderCoverage();
  } catch (error) {
    datasetStatus.textContent = error instanceof Error ? error.message : "The custom dataset could not be read.";
    datasetStatus.classList.remove("loaded");
  } finally { picker.value = ""; }
});

const CHECK_LABELS: Array<{ id: string; label: string }> = [
  { id: "structure", label: "Domain & URL structure" },
  { id: "licence", label: "Regulator licence registers" },
  { id: "warnings", label: "Regulator warning lists" },
  { id: "claim", label: "Claimed licence number" },
  { id: "entity", label: "Claimed legal entity" },
  { id: "dns", label: "DNS health & parking" },
  { id: "rdap", label: "Domain registration (RDAP)" },
  { id: "transport", label: "Certificates (CT logs)" },
  { id: "popularity", label: "Popularity (Tranco)" },
  { id: "reputation", label: "Independent reviews & sentiment" },
  { id: "archive", label: "Domain history (web archive)" },
  { id: "catalog", label: "Public casino catalogue" },
  { id: "threat", label: "Public threat & blocklists" },
  { id: "publisher", label: "Page claims" },
  { id: "game", label: "Game & provider" },
  { id: "infra", label: "Infrastructure" }
];

const STATE_BADGE: Record<CheckState, string> = {
  ok: "MATCH", info: "INFO", warn: "FLAG", fail: "FAIL", error: "N/A", skipped: "SKIP", running: "RUNNING"
};

/** One evidence item inside an expanded check row. */
function signalRow(item: ScanReport["evidence"][number]): string {
  const tone = item.state === "fail" ? "danger" : item.state === "warn" ? "warning" : "info";
  return `
    <li class="signal-row ${tone}">
      <span class="signal-dot"></span>
      <div class="signal-content">
        <div class="signal-title">
          <strong>${escapeHtml(item.label)}</strong>
          <span class="weight ${item.weight > 0 ? "pos" : item.weight < 0 ? "neg" : "zero"}">${item.weight > 0 ? "+" : ""}${item.weight}</span>
        </div>
        <p>${escapeHtml(item.detail)}</p>
        ${item.sourceUrl && safeUrl(item.sourceUrl) ? `<a href="${safeUrl(item.sourceUrl)}" target="_blank" rel="noopener noreferrer">Open primary source ↗</a>` : ""}
      </div>
    </li>`;
}

function renderReport(report: ScanReport) {
  const slotCheck = report.checks.find((check) => check.id === "game");
  const gameEvidence = slotCheck?.evidence ?? [];
  const isSlotScan = Boolean(gameEvidence.length);
  const knownStudio = gameEvidence.find((item) => item.id === "game.studio")?.label.replace("Known game studio: ", "");
  const gameFlag = gameEvidence.find((item) => item.state === "fail");
  const verdictLabel: Record<ScanVerdict, string> = {
    real: isSlotScan && knownStudio ? "REAL GAME · STUDIO VERIFIED" : "REAL · LICENSED",
    caution: isSlotScan ? "GAME CAUTION" : "REAL · CAUTION",
    unverified: "NOT ENOUGH DATA",
    fake: isSlotScan && gameFlag ? "FAKE / RE-SKINNED GAME" : "FAKE / HIGH RISK"
  };
  const verdictHeadline: Record<ScanVerdict, string> = {
    real: isSlotScan ? (knownStudio ? `${knownStudio} game on a licensed operator` : "Game page on a licensed operator") : "This operator checks out",
    caution: isSlotScan ? "Game real enough — read the flags" : "Real brand — read the flags",
    unverified: "Too little public data",
    fake: isSlotScan && gameFlag ? "This slot is not what it claims" : "Fake or unsafe signals"
  };

  // Compact signal chips: what actually moved the score, positive and negative.
  const positives = report.evidence.filter((item) => item.weight >= 6).sort((a, b) => b.weight - a.weight).slice(0, 4);
  const negatives = report.evidence.filter((item) => item.weight < 0).sort((a, b) => a.weight - b.weight).slice(0, 3);
  const chip = (item: typeof report.evidence[number], tone: "good" | "bad") =>
    `<span class="signal-chip ${tone}" title="${escapeHtml(item.detail)}">${tone === "good" ? "+" : "−"}${Math.abs(item.weight)} · ${escapeHtml(item.label)}</span>`;

  // Always show what the URL was understood to be. The previous build only said
  // "slot" when a game was flagged, so a user pasting a game link saw an operator
  // report with no mention of the game at all.
  const slot = report.slot;
  const slotDescriptor = slot?.isGame
    ? `Game page${slot.game ? ` · ${gameTitle(slot.game)}` : ""}${slot.provider ? ` · studio route “${slot.provider}”` : ""}`
    : slot && slot.role === "page"
      ? `Sub-page of ${report.root}`
      : `Operator home page`;
  const gameItem = gameEvidence.find((item) => /^game\.(studio|studio\.unknown|mismatch|clone|route)$/.test(item.id))
    ?? gameEvidence.find((item) => item.state === "fail");
  const slotPill = gameItem?.state === "fail" ? "fail" : gameItem?.state === "warn" ? "warn" : "ok";
  const slotLine = `<span class="slot-pill ${slotPill}">${slot?.isGame ? "SLOT" : "URL"}</span>${escapeHtml(slotDescriptor)}`;
  void isSlotScan;

  const licences = report.licenceMatches.slice(0, 3).map((licence) => {
    const status = evaluateStatus(licence);
    return `<a class="licence-chip ${status.kind}" href="${safeUrl(licence.sourceUrl) ?? "#"}" target="_blank" rel="noopener noreferrer">
      <span>${escapeHtml(licence.regulator)}</span><strong>${escapeHtml(licence.licensee)}</strong>
      <em>${escapeHtml(licence.licenceNumber || "no number published")} · ${status.kind}</em>
    </a>`;
  }).join("");

  result.classList.remove("live");
  result.innerHTML = `
    <div class="result-head">
      <div><span class="card-kicker">VERDICT</span><h2>${verdictHeadline[report.verdict]}</h2></div>
      <span class="verdict ${report.verdict}">${verdictLabel[report.verdict]}</span>
    </div>
    <div class="score-panel">
      <div class="score-main"><span>TRUST SCORE</span><strong>${report.score}<small>/100</small></strong></div>
      <div class="score-meta">
        <div class="score-track" role="img" aria-label="Trust score ${report.score} out of 100"><i style="width:${report.score}%"></i><b class="score-band ${report.verdict}">${bandLabel(report.score)}</b></div>
        <p><strong>${escapeHtml(report.root)}</strong> · confidence ${report.confidence}% · ${report.recordsChecked.toLocaleString("en")} licence records from ${report.regulatorsChecked} registers</p>
        ${slotLine ? `<p class="score-slot">${slotLine}</p>` : ""}
      </div>
    </div>
    <div class="score-explainer">
      <div class="explainer-grid">
        <div class="explainer-col lifted">
          <span class="explainer-title">What lifted the score</span>
          ${report.explanation.lifted.length
            ? `<ul>${report.explanation.lifted.map((item) => `<li><b>+${item.weight}</b><span>${escapeHtml(item.label)}</span></li>`).join("")}</ul>`
            : `<p class="explainer-empty">Nothing positive yet — every check below is either silent or unavailable.</p>`}
        </div>
        <div class="explainer-col missing">
          <span class="explainer-title">What could not be checked</span>
          ${report.explanation.unresolved.length || report.explanation.missing.length
            ? `<ul>${report.explanation.unresolved.map((item) => `<li><b>?</b><span>${escapeHtml(item.reason)}</span></li>`).join("")}
               ${report.explanation.missing
                 .filter((label) => !/archive|publisher|page claims/i.test(label))
                 .filter((label) => !report.explanation.unresolved.some((item) => item.reason.startsWith(label.split(" ")[0]) || item.label.includes(label.split(" ")[0])))
                 .filter((label) => !/claimed|\bgame\b|legal entity|publisher|page claims/i.test(label))
                 .slice(0, 2)
                 .map((label) => `<li><b>?</b><span>${escapeHtml(label)} — no result from this source</span></li>`).join("")}</ul>`
            : `<p class="explainer-empty">Every check returned usable data.</p>`}
        </div>
      </div>
      ${report.explanation.nextStep ? `<p class="explainer-next"><span>Next evidence that would change this</span>${escapeHtml(report.explanation.nextStep)}</p>` : ""}
    </div>
    <details class="summary-toggle"><summary>What this verdict means</summary><p>${escapeHtml(report.summary)}</p></details>
    ${negatives.length ? `<div class="signal-chips">${negatives.map((item) => chip(item, "bad")).join("")}</div>` : ""}
    ${licences ? `<div class="licence-list">${licences}</div>` : ""}

    <details class="details-toggle">
      <summary>All ${report.checks.length} checks <span>· ${report.evidence.length} evidence items</span></summary>
      <ul class="live-list done">${report.checks.map((check) => `
        <li class="live-row ${check.status}">
          <span class="live-badge ${check.status}">${STATE_BADGE[check.status] ?? check.status.toUpperCase()}</span>
          <span class="live-label">${escapeHtml(check.label)}</span>
          <b class="live-state">${escapeHtml(shortSummary(check.summary))}</b>
          <details class="row-detail"><summary aria-label="Show evidence"></summary>
            <ul class="signals-list">${check.evidence.length ? check.evidence.map(signalRow).join("") : '<li class="empty-signal">No evidence collected for this check.</li>'}</ul>
          </details>
        </li>`).join("")}</ul>
    </details>

    <p class="disclaimer">Register matches prove a regulator lists the domain — not fair play, payouts or the live game binary. A missing record does not prove fraud. Snapshot ${escapeHtml(registry.generatedAt?.slice(0, 10) ?? "unknown")}.</p>`;
  result.classList.remove("hidden");
  result.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

const shortLabel = (text: string) => {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 34 ? `${clean.slice(0, 31)}…` : clean;
};

function renderSkeleton(host: string) {
  liveDone = 0;
  liveTotal = SCAN_CHECK_IDS.length;
  result.classList.remove("hidden");
  result.classList.add("live");
  result.innerHTML = `
    <div class="result-head"><div><span class="card-kicker">LIVE VERIFICATION</span><h2>Checking ${escapeHtml(host)}</h2></div><span class="verdict running">SCANNING</span></div>
    <p class="result-summary">Registers, warning lists, DNS, RDAP, certificates, reviews and archive history are collected in parallel. Each check appears here as it answers.</p>
    <div class="live-focus" role="status" aria-live="polite">
      <div class="live-focus-row">
        <span class="spinner"></span>
        <span class="live-focus-label" id="live-label">Starting…</span>
        <b class="live-focus-state" id="live-state"></b>
      </div>
      <div class="live-progress"><i id="live-progress" style="width:0%"></i></div>
      <p class="live-focus-meta"><span id="live-counter">0</span> of ${liveTotal} checks complete</p>
    </div>`;
  result.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

let liveDone = 0;
let liveTotal = SCAN_CHECK_IDS.length;

/**
 * The scan shows exactly one check at a time: the label swaps as each stage
 * completes, so the card stays calm instead of filling with fifteen rows.
 */
function updateLiveFocus(check: CheckResult) {
  liveDone += 1;
  const label = result.querySelector<HTMLElement>("#live-label");
  const state = result.querySelector<HTMLElement>("#live-state");
  const progress = result.querySelector<HTMLElement>("#live-progress");
  const counter = result.querySelector<HTMLElement>("#live-counter");
  const row = result.querySelector<HTMLElement>(".live-focus-row");
  if (row) {
    row.classList.remove("pending", "ok", "warn", "fail", "info", "skipped", "error");
    row.classList.add(check.status);
  }
  if (label) label.textContent = `${check.label} — ${shortSummary(check.summary)}`;
  if (state) {
    state.textContent = STATE_BADGE[check.status] ?? check.status.toUpperCase();
    state.className = `live-focus-state ${check.status}`;
  }
  if (progress) progress.style.width = `${Math.round((liveDone / liveTotal) * 100)}%`;
  if (counter) {
    counter.textContent = String(liveDone);
    // Re-trigger the tick animation on every completed check.
    const meta = counter.closest<HTMLElement>(".live-focus-meta");
    if (meta) { meta.classList.remove("tick"); void meta.offsetWidth; meta.classList.add("tick"); }
  }
}

/** Plain-language band for a 0-100 score, so "9" is not just a mystery number. */
function bandLabel(score: number): string {
  if (score >= 80) return "strong evidence";
  if (score >= 60) return "good evidence";
  if (score >= 40) return "mixed evidence";
  if (score >= 20) return "thin evidence";
  if (score > 0) return "very thin evidence";
  return "no traceable evidence";
}

/**
 * Last scans, kept in this browser only. It makes the tool feel like a tool —
 * you can compare two operators — without a backend or a cookie banner.
 */
interface RecentScan { root: string; score: number; verdict: string; at: number }
const RECENT_KEY = "slotverifier.recent.v1";

function readRecent(): RecentScan[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((item) => item && typeof item.root === "string").slice(0, 4) : [];
  } catch { return []; }
}

function rememberScan(report: ScanReport) {
  try {
    const entry: RecentScan = { root: report.root, score: report.score, verdict: report.verdict, at: Date.now() };
    const next = [entry, ...readRecent().filter((item) => item.root !== entry.root)].slice(0, 4);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch { /* storage can be disabled; the strip is a convenience */ }
}

function renderRecent() {
  const host = document.querySelector<HTMLElement>("#recent-scans");
  if (!host) return;
  const recent = readRecent();
  if (recent.length < 2) { host.innerHTML = ""; host.classList.add("hidden"); return; }
  host.classList.remove("hidden");
  host.innerHTML = `<span class="recent-label">Recent in this browser</span>${recent.map((item) => `
    <button type="button" class="recent-chip ${item.verdict}" data-url="${escapeHtml(item.root)}">
      <b>${item.score}</b>${escapeHtml(item.root)}
    </button>`).join("")}`;
  for (const chip of host.querySelectorAll<HTMLButtonElement>(".recent-chip")) {
    chip.addEventListener("click", () => {
      input.value = chip.dataset.url ?? "";
      form.requestSubmit();
    });
  }
}

const shortSummary = (text: string) => {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 64 ? `${clean.slice(0, 61)}…` : clean;
};

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  await registryReady;
  const raw = input.value.trim();
  if (!raw) return;
  const button = form.querySelector<HTMLButtonElement>(".scan-button")!;
  const buttonLabel = button.querySelector("span")!;
  button.disabled = true;
  buttonLabel.textContent = "Scanning…";
  metadataStatus.textContent = "";
  let host = raw;
  try { host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname; } catch { /* handled below */ }
  renderSkeleton(host);
  try {
    await Promise.all([reviewsReady, catalogReady]);
    const report = await runScan({
      url: raw,
      registry,
      reviews,
      catalog,
      fetcher: fetch.bind(globalThis),
      // The total comes from the scan plan, so the counter never jumps mid-run.
      onCheckStart: () => undefined,
      onCheck: (check) => updateLiveFocus(check)
    });
    renderReport(report);
    metadataStatus.textContent = `Scan complete · ${report.evidence.length} evidence items · ${report.verdict}.`;
    rememberScan(report);
    renderRecent();
  } catch (error) {
    const message = error instanceof Error ? error.message : "The scan could not be completed.";
    metadataStatus.textContent = message;
    result.classList.remove("hidden");
    result.innerHTML = `<div class="result-head"><div><span class="card-kicker">SCAN ERROR</span><h2>Verification could not run</h2></div><span class="verdict high-risk">ERROR</span></div><p class="result-summary">${escapeHtml(message)}</p>`;
  } finally {
    button.disabled = false;
    buttonLabel.textContent = "Run verification";
  }
});

/* Prefill from ?url= so shared links re-run the same check. */
const prefill = new URLSearchParams(location.search).get("url");
if (prefill) {
  input.value = prefill;
  setTimeout(() => form.requestSubmit(), 400);
}

export { registrableDomain, normalizeHost };
export type { LicenceRecord };
