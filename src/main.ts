import "./style.css";
import { inspectUrl } from "./domain";
import { EMPTY_DATASET, lookupDomainRdap, validateDataset, verifySubmission, type Evidence, type VerificationDataset } from "./verification";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("App root element #app was not found.");

app.innerHTML = `
  <main class="shell">
    <header class="topbar"><a class="brand" href="/" aria-label="Slot Verifier home"><span class="brand-mark">SV</span><span>slot<span class="brand-light">verifier</span></span></a><span class="top-note">Independent game & casino checks</span></header>
    <section class="hero">
      <div class="eyebrow"><span class="pulse"></span> TRUST, NOT GUESSWORK</div>
      <h1>Is this slot<br /><span>the real deal?</span></h1>
      <p class="intro">Check casino identity, domain registration and game-provider claims against evidence you supply from primary sources. Everything runs in your browser.</p>
      <form id="check-form" class="check-form">
        <label class="sr-only" for="slot-url">Casino or slot URL</label><input id="slot-url" name="url" type="text" inputmode="url" autocomplete="url" placeholder="Casino or slot URL…" required />
        <button type="submit">Run checks <span aria-hidden="true">↗</span></button>
        <div class="fields">
          <label>Casino / operator<input id="operator-name" placeholder="e.g. Example Casino" /></label>
          <label>Slot title<input id="game-title" placeholder="e.g. Book of…" /></label>
          <label>Claimed provider<input id="provider-name" placeholder="e.g. Pragmatic Play" /></label>
          <label>Legal licensee<input id="legal-entity" placeholder="Company from casino terms" /></label>
          <label>Licence number<input id="license-number" placeholder="Licence reference" /></label>
          <label>Game software version<input id="software-version" placeholder="Optional version" /></label>
          <label>Game build signature<input id="digital-signature" placeholder="Optional SHA/signature" /></label>
        </div>
      </form>
      <div class="dataset-row"><label class="import-button" for="dataset-file">Import regulator + provider JSON</label><input id="dataset-file" type="file" accept=".json,application/json" hidden /><span id="dataset-status">No datasets loaded · checks will remain Unverified unless evidence is imported</span></div>
      <p class="privacy-note">No backend · no account · no API key · imported data stays in this browser session.</p>
    </section>
    <section id="result" class="result hidden" aria-live="polite"></section>
    <section class="how">
      <div><span class="step">01</span><h2>Casino identity</h2><p>Compare the exact domain and operator with an imported regulator record.</p></div>
      <div><span class="step">02</span><h2>Game provenance</h2><p>Match the title and claimed provider against an imported official catalogue.</p></div>
      <div><span class="step">03</span><h2>Domain intelligence</h2><p>Retrieve public RDAP registration metadata where the registry allows browser access.</p></div>
    </section>
    <footer><span>Slot Verifier <span id="year"></span></span><span>Evidence-led · Missing data is not proof of fraud</span></footer>
  </main>`;
document.querySelector("#year")!.textContent = String(new Date().getFullYear());

let dataset: VerificationDataset = EMPTY_DATASET;
const form = document.querySelector<HTMLFormElement>("#check-form")!;
const input = document.querySelector<HTMLInputElement>("#slot-url")!;
const result = document.querySelector<HTMLElement>("#result")!;
const status = document.querySelector<HTMLElement>("#dataset-status")!;

document.querySelector<HTMLInputElement>("#dataset-file")!.addEventListener("change", async (event) => {
  const file = (event.currentTarget as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    dataset = validateDataset(JSON.parse(await file.text()));
    status.textContent = `Loaded ${dataset.operators.length} operators and ${dataset.games.length} games${dataset.updatedAt ? ` · snapshot ${dataset.updatedAt}` : ""}`;
  } catch (error) {
    dataset = EMPTY_DATASET;
    status.textContent = error instanceof Error ? error.message : "Could not read dataset.";
  }
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const verification = verifySubmission({
    inspection: inspectUrl(input.value),
    operatorName: document.querySelector<HTMLInputElement>("#operator-name")!.value,
    gameTitle: document.querySelector<HTMLInputElement>("#game-title")!.value,
    providerName: document.querySelector<HTMLInputElement>("#provider-name")!.value,
    legalEntity: document.querySelector<HTMLInputElement>("#legal-entity")!.value,
    licenseNumber: document.querySelector<HTMLInputElement>("#license-number")!.value,
    softwareVersion: document.querySelector<HTMLInputElement>("#software-version")!.value,
    digitalSignature: document.querySelector<HTMLInputElement>("#digital-signature")!.value,
    dataset
  });
  result.classList.remove("hidden");
  result.innerHTML = '<p class="result-summary">Checking local evidence and querying public RDAP…</p>';
  const rdap = await lookupDomainRdap(verification.domain);
  renderResult(verification.verdict, verification.title, verification.summary, verification.domain, [...verification.evidence, ...rdap], verification.datasetUpdatedAt);
});

function renderResult(verdict: string, title: string, summary: string, domain: string, evidence: Evidence[], updatedAt?: string) {
  const rows = evidence.map((item) => `<li class="signal ${item.level}"><span class="signal-dot"></span><div><strong>${escapeHtml(item.label)}</strong><p>${escapeHtml(item.detail)}</p>${item.sourceUrl ? `<a href="${safeExternalUrl(item.sourceUrl)}" target="_blank" rel="noopener noreferrer">Open source ↗</a>` : ""}</div></li>`).join("");
  result.innerHTML = `
    <div class="result-head"><div><span class="result-kicker">EVIDENCE REPORT</span><h2>${escapeHtml(title)}</h2></div><span class="verdict ${verdict}">${verdict.toUpperCase()}</span></div>
    <p class="result-summary">${escapeHtml(summary)}</p><div class="host"><span>DOMAIN</span><strong>${escapeHtml(domain)}</strong></div>
    <ul class="signals">${rows || '<li class="empty-signal">No evidence.</li>'}</ul>
    <p class="disclaimer">RDAP confirms domain registration metadata, not casino licensing. Verdicts use only the imported dataset and supplied claims. A Verified result means the imported records matched; always open primary sources and check freshness.${updatedAt ? ` Dataset snapshot: ${escapeHtml(updatedAt)}.` : ""}</p>`;
  result.scrollIntoView({ behavior: "smooth", block: "nearest" });
}
function safeExternalUrl(value: string): string {
  try { const url = new URL(value); return url.protocol === "https:" ? escapeHtml(url.toString()) : "#"; } catch { return "#"; }
}
function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!);
}
