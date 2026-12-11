import "./style.css";
import { inspectUrl, isSpecificGameUrl } from "./domain";
import { EMPTY_DATASET, calculateTrustScore, lookupDomainRdap, validateDataset, verifySubmission, type Evidence, type VerificationDataset } from "./verification";
import { importUkgcBusinessRegister } from "./ukgc-csv";
import { inspectPageMetadata } from "./page-metadata";
import { searchCasinoReputation, rootDomain } from "./reputation-search";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("App root element #app was not found.");

app.innerHTML = `
  <div class="ambient ambient-one" aria-hidden="true"></div>
  <div class="ambient ambient-two" aria-hidden="true"></div>
  <main class="shell">
    <header class="topbar">
      <a class="brand" href="./" aria-label="Slot Verifier home">
        <span class="brand-mark"><img src="./slot-verifier-icon.svg" alt="" width="39" height="39" /></span>
        <span class="brand-name">slot<span>verifier</span></span>
      </a>
      <nav class="nav-links" aria-label="Main navigation"><a href="#method">How it works</a><a href="#signals">What we check</a></nav>
      <span class="top-note"><i></i> Browser-run · public sources</span>
    </header>

    <section class="hero">
      <div class="hero-copy">
        <div class="eyebrow"><span class="eyebrow-line"></span> INDEPENDENT CASINO INTELLIGENCE</div>
        <h1>Know what’s<br />behind the <em>spin.</em></h1>
        
        <div class="hero-proof">
          <span><b class="proof-icon">✓</b> No account required</span>
          <span><b class="proof-icon">⌁</b> Runs in your browser</span>
          <span><b class="proof-icon">↗</b> Sources attached</span>
        </div>
      </div>

      <section class="scanner-card glass reveal" aria-labelledby="scan-title">
        <div class="scanner-top">
          <div><span class="card-kicker">NEW SCAN</span><h2 id="scan-title">Check a casino or slot</h2></div>
          <span class="live-pill"><i></i> READY</span>
        </div>
        <form id="check-form" class="check-form">
          <label class="field-label" for="slot-url">WEBSITE OR GAME URL</label>
          <div class="url-field"><span class="url-icon">↗</span><input id="slot-url" name="url" type="text" inputmode="url" autocomplete="url" placeholder="https://casino.example/slots/…" required /><span class="secure-mark">⌑</span></div>
          <button class="scan-button" type="submit"><span>Run verification</span><b>↗</b></button><p id="metadata-status" class="metadata-status" aria-live="polite"></p>
        </form>
        <details class="data-tools"><summary>Data sources &amp; manual imports <span>OPTIONAL</span></summary>
        <div class="dataset-panel">
          <div class="dataset-icon">⇧</div>
          <div class="dataset-copy"><strong>Bring your source data</strong><span id="dataset-status">No regulator or provider dataset loaded</span></div>
          <label class="import-button" for="dataset-file">Import JSON</label>
          <input id="dataset-file" type="file" accept=".json,application/json" hidden />
        </div>
        <div class="dataset-source">
          <div class="dataset-source-heading"><strong>UK Gambling Commission register</strong><span>Official business data · Great Britain</span></div>
          <label class="snapshot-date">Register “Last updated” date<input id="ukgc-date" type="date" /></label>
          <div class="dataset-source-actions">
            <label class="import-button" for="ukgc-files">Import 4 UKGC CSVs</label>
            <input id="ukgc-files" type="file" accept=".csv,text/csv" multiple hidden />
            <a href="https://www.gamblingcommission.gov.uk/public-register/businesses/download" target="_blank" rel="noopener noreferrer">Get official CSV files ↗</a>
            <a href="https://www.gamblingcommission.gov.uk/terms-of-use" target="_blank" rel="noopener noreferrer">Reuse terms ↗</a>
          </div>
          <details class="source-help"><summary>Import notes</summary><p>Download businesses, licences, domain names and trading names CSVs. The four files are joined locally by account number. Enter the date shown on the register page, not today’s date.</p></details>
        </div>
        <div class="regulator-panel">
          <div class="dataset-source-heading"><strong>Official regulator lookups</strong><span>Live primary-source portals · manual confirmation</span></div>
          <div class="regulator-grid">
            <article class="regulator-card">
              <div><strong>Sweden · Spelinspektionen</strong><span>Valid licences, permit holders and registered gaming-site URLs.</span></div>
              <a href="https://www2.spelinspektionen.se/licens-o-tillstand/licensregister/" target="_blank" rel="noopener noreferrer">Open Swedish licence register ↗</a>
            </article>
            <article class="regulator-card">
              <div><strong>Malta · MGA</strong><span>Search licensees by name, status, URL or gaming service; check a submitted URL and review unauthorised-URL notices.</span></div>
              <div class="regulator-links">
                <a href="https://mgalicenseeregister.mga.org.mt/" target="_blank" rel="noopener noreferrer">Licensee register ↗</a>
                <a href="https://mgaurlchecker.mga.org.mt/" target="_blank" rel="noopener noreferrer">URL checker ↗</a>
                <a href="https://www.mga.org.mt/player-hub/unauthorised-urls/" target="_blank" rel="noopener noreferrer">Unauthorised URLs ↗</a>
              </div>
            </article>
          </div>
          <details class="source-help"><summary>How to use regulator registers</summary><p>These are direct links to regulator-operated services. Their interactive registers are not scraped or mirrored by this browser-only app; open the relevant source and compare the exact legal entity, licence status, activity and domain. A manual lookup alone does not change the app&#39;s verdict to Verified.</p></details>
        </div>
        </details>
        <p class="privacy-note"><span>◈</span> Imports stay local · page and search requests may use Jina Reader.</p>
      </section>
    </section>

    <section id="result" class="result glass hidden" aria-live="polite"></section>

    <section class="trust-strip glass reveal" id="method">
      <div class="trust-heading"><span class="card-kicker">THE VERIFICATION MODEL</span><h2>Evidence over appearance.</h2></div>
      <div class="trust-step"><span>01</span><div><strong>Identity</strong><p>Legal entity, licence and exact domain.</p></div></div>
      <div class="trust-step"><span>02</span><div><strong>Warnings</strong><p>Regulator notices and lookalike domains.</p></div></div>
      <div class="trust-step"><span>03</span><div><strong>Game build</strong><p>Provider, version and published test data.</p></div></div>
    </section>

    <section class="signals-section" id="signals">
      <div class="section-heading"><div><span class="card-kicker">WHAT WE LOOK FOR</span><h2>Small details. Big difference.</h2></div></div>
      <div class="feature-grid">
        <article class="feature-card glass reveal"><span class="feature-number">01 / DOMAIN</span><div class="feature-symbol">⌘</div><h3>Copycat addresses</h3></article>
        <article class="feature-card glass reveal"><span class="feature-number">02 / LICENCE</span><div class="feature-symbol">◇</div><h3>Real licence details</h3></article>
        <article class="feature-card glass reveal"><span class="feature-number">03 / GAME</span><div class="feature-symbol">✳</div><h3>Game provenance</h3></article>
      </div>
    </section>

    <footer class="site-footer"><div class="footer-main"><a class="brand footer-brand" href="./"><span class="brand-mark"><img src="./slot-verifier-icon.svg" alt="" width="39" height="39" /></span><span class="brand-name">slot<span>verifier</span></span></a><div class="footer-links"><a href="#method">Method</a><a href="#signals">Checks</a><a href="https://github.com/zmlsaggg" target="_blank" rel="noopener noreferrer">GitHub ↗</a><a href="https://github.com/zmlsaggg/casinotest" target="_blank" rel="noopener noreferrer">Source code ↗</a></div></div><div class="footer-info"><details><summary>About this project</summary><p>Slot Verifier is an independent, browser-based tool for reviewing casino domains, operator licence claims and slot-game identity. It compares submitted claims with available primary-source records and public domain-registration signals.</p></details><details><summary>Evidence &amp; limitations</summary><p>Checks are weighted by evidence quality. Weak signals, missing records, young domains or HTTPS alone do not prove that a site is fraudulent. RDAP confirms domain-registration metadata, not casino licensing. A positive match does not certify a live game binary or guarantee an operator’s honesty.</p></details><details><summary>Privacy</summary><p>Imported CSV and JSON data are processed locally. If direct page reading is blocked, the URL is sent to Jina Reader; reputation searches also send the root-domain query to Jina Reader. RDAP lookups go to rdap.org.</p></details></div><div class="footer-bottom"><span>Evidence-led. Never trust a badge alone.</span><span>© <span id="year"></span> Slot Verifier</span></div></footer>
  </main>`;
document.querySelector("#year")!.textContent = String(new Date().getFullYear());

let dataset: VerificationDataset = EMPTY_DATASET;
const form = document.querySelector<HTMLFormElement>("#check-form")!;
const input = document.querySelector<HTMLInputElement>("#slot-url")!;
const result = document.querySelector<HTMLElement>("#result")!;
const status = document.querySelector<HTMLElement>("#dataset-status")!;

async function loadOfficialRegister(): Promise<void> {
  status.textContent = "Loading latest cached UKGC public register…";
  try {
    const url = new URL("data/ukgc-register.json", document.baseURI);
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const publicData = validateDataset(await response.json());
    if (!publicData.operators.length) throw new Error("The published register snapshot is empty.");
    dataset = publicData;
    status.textContent = `Auto-loaded ${dataset.operators.length} official UKGC licence records · source date ${dataset.updatedAt ?? "unknown"}`;
    status.classList.add("loaded");
  } catch (error) {
    status.textContent = "UKGC snapshot unavailable; automatic RDAP and public regulator lookups will still run.";
    status.classList.remove("loaded");
    console.warn("Official UKGC register could not be loaded:", error);
  }
}
const datasetReady = loadOfficialRegister();

document.querySelector<HTMLInputElement>("#dataset-file")!.addEventListener("change", async (event) => {
  const file = (event.currentTarget as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    dataset = validateDataset(JSON.parse(await file.text()));
    status.textContent = `Loaded ${dataset.operators.length} operators · ${dataset.games.length} games · ${dataset.deniedUrls?.length ?? 0} warning domains${dataset.updatedAt ? ` · ${dataset.updatedAt}` : ""}`;
    status.classList.add("loaded");
  } catch (error) {
    dataset = EMPTY_DATASET;
    status.textContent = error instanceof Error ? error.message : "Could not read dataset.";
    status.classList.remove("loaded");
  }
});

document.querySelector<HTMLInputElement>("#ukgc-files")!.addEventListener("change", async (event) => {
  const picker = event.currentTarget as HTMLInputElement;
  const files = Array.from(picker.files ?? []);
  if (!files.length) return;
  try {
    const snapshotDate = document.querySelector<HTMLInputElement>("#ukgc-date")!.value;
    const source = await Promise.all(files.map(async (file) => ({ name: file.name, text: await file.text() })));
    dataset = validateDataset(importUkgcBusinessRegister(source, snapshotDate));
    status.textContent = `UKGC loaded: ${dataset.operators.length} licence records · ${new Set(dataset.operators.map((row) => row.name)).size} licensees · ${dataset.updatedAt}`;
    status.classList.add("loaded");
  } catch (error) {
    dataset = EMPTY_DATASET;
    status.textContent = error instanceof Error ? error.message : "Could not import UKGC CSV files.";
    status.classList.remove("loaded");
  } finally {
    picker.value = "";
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  await datasetReady;
  const button = form.querySelector<HTMLButtonElement>(".scan-button")!;
  const metadataStatus = document.querySelector<HTMLElement>("#metadata-status")!;
  const inspection = inspectUrl(input.value);
  if (!inspection.hostname || !inspection.normalizedUrl) {
    const invalid = verifySubmission({ inspection, operatorName: "", legalEntity: "", licenseNumber: "", gameTitle: "", providerName: "", softwareVersion: "", digitalSignature: "", dataset });
    result.classList.remove("hidden");
    renderResult(invalid.verdict, invalid.title, invalid.summary, invalid.domain, invalid.evidence, invalid.datasetUpdatedAt, invalid.trustScore);
    return;
  }
  button.disabled = true;
  button.querySelector("span")!.textContent = "Scanning…";
  const domain = rootDomain(inspection.hostname);
  const submittedUrl = new URL(inspection.normalizedUrl);
  const domainOnlyScan = !isSpecificGameUrl(inspection.normalizedUrl);
  result.classList.remove("hidden");
  result.innerHTML = `
    <div class="result-head"><div><span class="card-kicker">LIVE VERIFICATION</span><h2>Collecting evidence</h2></div><span class="verdict">SCANNING</span></div>
    <p class="result-summary">${domainOnlyScan ? "Casino-domain checks are running. Game/provider checks are intentionally skipped because you submitted only the root domain." : `Casino checks are running against <strong>${escapeHtml(domain)}</strong>; game clues are evaluated only if the page identifies a specific slot.`}</p>
    <ol class="scan-progress" id="scan-progress">
      <li data-step="page" class="running"><i></i><span>Reading casino identity and publisher metadata</span><b>RUNNING</b></li>
      <li data-step="licence" class="running"><i></i><span>Matching exact domain against official regulator records</span><b>WAITING</b></li>
      <li data-step="rdap" class="running"><i></i><span>Checking domain registration and nameservers</span><b>WAITING</b></li>
      <li data-step="reviews" class="running"><i></i><span>Searching independent review platforms for the root domain</span><b>WAITING</b></li>
    </ol>`;
  const step = (name: string, state: "running" | "done" | "unavailable", label?: string) => {
    const row = result.querySelector<HTMLElement>(`[data-step="${name}"]`);
    if (!row) return;
    row.className = state;
    const badge = row.querySelector("b");
    if (badge) badge.textContent = label ?? (state === "done" ? "DONE" : state === "unavailable" ? "SKIPPED" : "RUNNING");
  };
  try {
    metadataStatus.textContent = "Reading public page metadata; publisher claims are not treated as proof.";
    const metadata = await inspectPageMetadata(inspection.normalizedUrl, AbortSignal.timeout(14000));
    step("page", metadata.method === "unavailable" ? "unavailable" : "done");
    step("licence", dataset.operators.length ? "done" : "unavailable", dataset.operators.length ? "DATA LOADED" : "NO DATA");
    const detectedName = metadata.operatorName || inspection.hostname.split(".")[0].replace(/[-_]+/g, " ");
    const verification = verifySubmission({
      inspection, operatorName: detectedName, legalEntity: metadata.legalEntity ?? "",
      licenseNumber: metadata.licenseNumber ?? "", gameTitle: domainOnlyScan ? "" : metadata.gameTitle ?? "",
      providerName: domainOnlyScan ? "" : metadata.providerName ?? "", softwareVersion: "", digitalSignature: "", dataset
    });
    const metadataEvidence: Evidence[] = metadata.notes.map((note) => ({
      level: "warning", label: metadata.method === "unavailable" ? "Automatic page inspection unavailable" : "Publisher metadata extracted",
      detail: note, sourceUrl: metadata.method === "reader" ? "https://r.jina.ai/" : undefined
    }));
    if (metadata.pageTitle) metadataEvidence.push({ level: "info", label: "Page title", detail: metadata.pageTitle });
    if (!domainOnlyScan && metadata.providerName) metadataEvidence.push({
      level: "info", label: "Game provider clue from page metadata",
      detail: `The page references ${metadata.providerName}. This is a publisher-side clue, not an authenticated game API.`
    });
    metadataStatus.textContent = "Page read complete. Checking RDAP and independent review sources in parallel…";
    step("rdap", "running"); step("reviews", "running");
    const [rdap, reputation] = await Promise.all([
      lookupDomainRdap(domain, AbortSignal.timeout(12000)),
      searchCasinoReputation(inspection.hostname, AbortSignal.timeout(15000))
    ]);
    step("rdap", rdap.some((item) => item.label === "RDAP unavailable") ? "unavailable" : "done");
    step("reviews", reputation.some((item) => item.label === "Reputation search unavailable") ? "unavailable" : "done");
    const allEvidence = [...verification.evidence, ...metadataEvidence, ...rdap, ...reputation];
    const score = calculateTrustScore(allEvidence);
    const verdict = verification.verdict === "fake" ? "fake" : verification.verdict === "real" && score >= 75 ? "real" : "no-enough-info";
    const title = verdict === "real" ? "Official operator evidence matched" : verdict === "fake" ? "Strong conflicting or adverse evidence" : "Not enough current evidence";
    const summary = verdict === "real"
      ? "An active regulator record matches the exact root domain. Supporting checks are shown below; this is not a guarantee of fair play."
      : verdict === "fake"
        ? "A strong mismatch or regulator warning was found. Review the linked primary source before using this site."
        : "The available sources do not yet establish a reliable licence match. Missing records or blocked page access do not mean the casino is fake.";
    metadataStatus.textContent = `Scan complete · ${metadata.method === "unavailable" ? "page reader blocked" : "page metadata read"} · ${allEvidence.length} evidence signals collected.`;
    renderResult(verdict, title, summary, domain, allEvidence, verification.datasetUpdatedAt, score);
  } catch (error) {
    metadataStatus.textContent = error instanceof Error ? error.message : "The scan could not be completed.";
    step("page", "unavailable");
  } finally {
    button.disabled = false;
    button.querySelector("span")!.textContent = "Run verification";
  }
});

function renderResult(verdict: string, title: string, summary: string, domain: string, evidence: Evidence[], updatedAt?: string, trustScore = calculateTrustScore(evidence)) {
  const rows = evidence.map((item) => `
    <li class="signal-row ${item.level}">
      <span class="signal-dot"></span><div class="signal-content"><strong>${escapeHtml(item.label)}</strong><p>${escapeHtml(item.detail)}</p>
      ${item.sourceUrl ? `<a href="${safeExternalUrl(item.sourceUrl)}" target="_blank" rel="noopener noreferrer">Open primary source ↗</a>` : ""}</div>
    </li>`).join("");
  result.innerHTML = `
    <div class="result-head"><div><span class="card-kicker">EVIDENCE REPORT</span><h2>${escapeHtml(title)}</h2></div><span class="verdict ${verdict}">${verdict === "real" ? "REAL" : verdict === "fake" ? "FAKE" : "NO ENOUGH INFO"}</span></div>
    <div class="score-panel"><div><span>TRUST SCORE</span><strong>${trustScore}<small>/100</small></strong></div><div class="score-track"><i style="width:${trustScore}%"></i></div><p>Weighted evidence score · primary records carry far more weight than HTTPS or search visibility.</p></div>
    <p class="result-summary">${escapeHtml(summary)}</p>
    <div class="result-domain"><span>ROOT DOMAIN CHECKED</span><strong>${escapeHtml(domain)}</strong></div>
    <ul class="signals-list">${rows || '<li class="empty-signal">No evidence to display.</li>'}</ul>
    <p class="disclaimer">RDAP confirms domain registration metadata, not casino licensing. A positive result only means current imported primary records match the claims; it does not certify the live game binary or guarantee operator honesty.${updatedAt ? ` Dataset snapshot: ${escapeHtml(updatedAt)}.` : ""}</p>`;
  result.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function safeExternalUrl(value: string): string {
  try { const url = new URL(value); return url.protocol === "https:" ? escapeHtml(url.toString()) : "#"; } catch { return "#"; }
}
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}
