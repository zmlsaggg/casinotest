const DEFAULT_UA =
  "SlotVerifier-OpenDataSync/2.0 (+https://github.com/zmlsaggg/casinotest; public-register research)";

/**
 * Fetch a URL as text with a timeout, one retry and a browser-like accept
 * header. Register endpoints are official public pages; we keep requests
 * conservative and never send credentials.
 */
export async function fetchText(url, { timeout = 30_000, retries = 1, accept = "text/html,application/xhtml+xml,application/json,text/plain,*/*" } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, {
        headers: { "User-Agent": DEFAULT_UA, Accept: accept, "Accept-Language": "en,sv,de;q=0.8" },
        redirect: "follow",
        signal: controller.signal
      });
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

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
