// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

// Vite serves JSON imports in tests exactly as the app consumes them at runtime.
import registry from "../public/data/registry.json";

async function mount() {
  document.body.innerHTML = `<div id="app"></div>`;
  // The app renders into #app on import, so each test needs a fresh module instance.
  vi.resetModules();
  return import("./app");
}

describe("application shell", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, "", "/");
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("registry.json")) return new Response(JSON.stringify(registry), { status: 200 });
      if (url.includes("sync-report.json")) return new Response(JSON.stringify({ sources: [] }), { status: 200 });
      // Page reads, RDAP and reputation search are offline in unit tests.
      throw new TypeError(`offline: ${url}`);
    }));
  });

  it("renders the scan form and coverage summary from the real snapshot", async () => {
    await mount();
    await vi.waitFor(() => {
      expect(document.querySelector("#coverage-grid")?.children.length ?? 0).toBeGreaterThan(3);
    }, { timeout: 3000 });
    const cards = [...document.querySelectorAll("#coverage-grid *")].map((node) => node.textContent ?? "").join(" ");
    expect(cards).toMatch(/UKGC|UK Gambling Commission/);
    expect(cards).toMatch(/Spelinspektionen/i);
    expect(document.querySelector<HTMLInputElement>("#slot-url")).toBeTruthy();
    expect(document.querySelector("#regulator-count")?.textContent).toMatch(/register/i);
  });

  it("prefills the scan field from ?url=", async () => {
    window.history.replaceState(null, "", "/?url=stake.com");
    await mount();
    const input = document.querySelector<HTMLInputElement>("#slot-url")!;
    await vi.waitFor(() => expect(input.value).toContain("stake.com"), { timeout: 2000 });
  });

  it("exposes one-click example scans", async () => {
    await mount();
    const chips = [...document.querySelectorAll<HTMLButtonElement>(".example-chip")];
    expect(chips.length).toBeGreaterThanOrEqual(3);
    expect(chips.map((chip) => chip.dataset.url)).toContain("https://stake.com");
  });

  it("produces a licensed verdict for stake.com end to end", async () => {
    window.history.replaceState(null, "", "/?url=stake.com");
    await mount();
    await vi.waitFor(() => {
      const badge = document.querySelector(".verdict.real, .verdict.caution");
      expect(badge?.textContent ?? "").toMatch(/REAL|LICENSED/i);
    }, { timeout: 8000 });
    const report = document.querySelector("#result")?.textContent ?? document.body.textContent ?? "";
    expect(report).toMatch(/stake\.com/);
    expect(report).not.toMatch(/not enough info/i);
    expect(report).toMatch(/Curaçao|CGA/);
  }, 20000);
});
