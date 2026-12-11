const DEFAULT_UA =
  "SlotVerifier-OpenDataSync/2.0 (+https://github.com/zmlsaggg/casinotest; public-register research)";

/**
 * Fetch a URL as text with a timeout, one retry and a browser-like accept
 * header. Register endpoints are official public pages; we keep requests
 * conservative and never send credentials.
 */
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

export async function fetchText(url, { timeout = 30_000, retries = 1, accept = "text/html,application/xhtml+xml,application/json,text/plain,*/*", browser = false } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const headers = browser
        ? {
          "User-Agent": BROWSER_UA,
          Accept: accept,
          "Accept-Language": "sv-SE,sv;q=0.9,en;q=0.8,de;q=0.7",
          "Accept-Encoding": "gzip, deflate, br",
          "Upgrade-Insecure-Requests": "1",
          "Sec-Fetch-Dest": "document",
          "Sec-Fetch-Mode": "navigate",
          "Sec-Fetch-Site": "none"
        }
        : { "User-Agent": DEFAULT_UA, Accept: accept, "Accept-Language": "en,sv,de;q=0.8" };
      const response = await fetch(url, { headers, redirect: "follow", signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
      return await response.text();
    } catch (error) {
      lastError = error;
      if (attempt < retries) await new Promise((resolve) => setTimeout(resolve, 800));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function fetchBuffer(url, { timeout = 60_000, retries = 1 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": DEFAULT_UA, Accept: "application/pdf,*/*" },
        redirect: "follow",
        signal: controller.signal
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
      return new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
      if (attempt < retries) await new Promise((resolve) => setTimeout(resolve, 800));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** Polite sequential runner: never hammer a regulator endpoint. */
export async function mapSeries(items, worker, delayMs = 120) {
  const output = [];
  for (const item of items) {
    output.push(await worker(item));
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return output;
}

/**
 * Bounded-concurrency runner for enumerations that must finish inside a CI job.
 * Keeps the in-flight count small so a regulator endpoint is never hammered, and
 * stops early once the shared deadline passes.
 */
export async function poolMap(items, worker, { concurrency = 6, deadline = Infinity, delayMs = 0 } = {}) {
  const results = new Array(items.length);
  let cursor = 0;
  const run = async () => {
    while (cursor < items.length) {
      if (Date.now() > deadline) return;
      const position = cursor++;
      try {
        results[position] = await worker(items[position], position);
      } catch (error) {
        results[position] = { error };
      }
      if (delayMs) await sleep(delayMs);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run));
  return results;
}

/** Runs the given tasks concurrently, returning whatever finished before the deadline. */
export async function raceDeadline(tasks, deadline) {
  const budget = Math.max(1_000, deadline - Date.now());
  return Promise.allSettled(tasks.map((task) => Promise.race([
    task,
    new Promise((resolve) => setTimeout(() => resolve(undefined), budget))
  ])));
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
