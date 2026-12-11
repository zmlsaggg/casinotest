import "./style.css";
import { inspectUrl } from "./domain";

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("App root element #app was not found.");

app.innerHTML = `
  <main class="shell">
    <header class="topbar">
      <a class="brand" href="/" aria-label="Slot Verifier home"><span class="brand-mark">SV</span><span>slot<span class="brand-light">verifier</span></span></a>
      <span class="top-note">Independent game & casino checks</span>
    </header>

    <section class="hero">
      <div class="eyebrow"><span class="pulse"></span> TRUST, NOT GUESSWORK</div>
      <h1>Is this slot<br /><span>the real deal?</span></h1>
      <p class="intro">Check where a slot comes from, who operates it, and whether the casino has verifiable credentials. Start with a link.</p>

      <form id="check-form" class="check-form">
        <label class="sr-only" for="slot-url">Casino or slot URL</label>
        <input id="slot-url" name="url" type="text" inputmode="url" autocomplete="url" placeholder="Paste casino or slot URL…" required />
        <button type="submit">Check link <span aria-hidden="true">↗</span></button>
      </form>
      <p class="privacy-note">The first-stage check runs locally. No account or API key required.</p>
    </section>

    <section id="result" class="result hidden" aria-live="polite"></section>

    <section class="how">
      <div><span class="step">01</span><h2>Casino identity</h2><p>Match the operator and domain against public licensing records.</p></div>
      <div><span class="step">02</span><h2>Game provenance</h2><p>Check provider identity, official game references, and suspicious copies.</p></div>
      <div><span class="step">03</span><h2>Evidence-based verdict</h2><p>Show the sources behind every finding, or say when evidence is missing.</p></div>
    </section>

    <footer><span>Slot Verifier <span id="year"></span></span><span>Early development · Results are not yet licensing checks</span></footer>
  </main>
`;

document.querySelector("#year")!.textContent = String(new Date().getFullYear());

const form = document.querySelector<HTMLFormElement>("#check-form")!;
const input = document.querySelector<HTMLInputElement>("#slot-url")!;
const result = document.querySelector<HTMLElement>("#result")!;

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const inspection = inspectUrl(input.value);
  const badgeClass = inspection.verdict;
  const signals = inspection.signals.length
    ? inspection.signals.map((signal) => `
      <li class="signal ${signal.level}">
        <span class="signal-dot"></span>
        <div><strong>${escapeHtml(signal.label)}</strong><p>${escapeHtml(signal.detail)}</p></div>
      </li>`).join("")
    : '<li class="empty-signal">No URL signals to display.</li>';

  result.innerHTML = `
    <div class="result-head">
      <div><span class="result-kicker">PRELIMINARY RESULT</span><h2>${escapeHtml(inspection.title)}</h2></div>
      <span class="verdict ${badgeClass}">UNVERIFIED</span>
    </div>
    <p class="result-summary">${escapeHtml(inspection.summary)}</p>
    ${inspection.hostname ? `<div class="host"><span>HOSTNAME</span><strong>${escapeHtml(inspection.hostname)}</strong></div>` : ""}
    <ul class="signals">${signals}</ul>
    <p class="disclaimer">Important: HTTPS and URL-format checks cannot confirm a casino licence or prove that a slot is an official provider build. A real verdict requires independent source verification.</p>
  `;
  result.classList.remove("hidden");
  result.scrollIntoView({ behavior: "smooth", block: "nearest" });
});

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]!);
}
