/**
 * Network access for the scan.
 *
 * The tool runs entirely in the browser, which has two hard limits the earlier
 * build kept hitting:
 *
 *  - **CORS.** Cloudflare's DoH endpoint, RDAP registries, review platforms and
 *    abuse feeds do not all send `Access-Control-Allow-Origin`. From a browser
 *    those requests fail, and the failure looked like "nothing found" — the
 *    exact bug the report was silently suffering from.
 *  - **Connection cap.** ~150 register rows, 8 cross-origin sources and a page
 *    read in parallel trip the per-host connection limit, so checks that do
 *    reach the network still time out.
 *
 * The relay is a small server-side function that answers one request with DNS,
 * RDAP, page HTML, review pages and threat feeds already fetched. It is used
 * first, with every direct request as a fallback, so the app keeps working when
 * the relay is unreachable (offline, blocked, or its free quota exhausted).
 */

/**
 * Hosted relay. In development the same contract is served by
 * `scripts/relay-dev.mjs` behind Vite's `/relay` proxy, so local scans exercise
 * every check even when the browser cannot reach supabase.co.
 */
/**
 * Where the optional relay lives. Set `VITE_RELAY_URL` at build time to point at
 * any Deno-compatible host (Deno Deploy, Workers, your own box). It defaults to
 * empty — a build with no relay at all — because the deployed site runs every
 * check in the browser and no dead backend URL should be baked into it. The value
 * is baked in at build time, so attaching a relay is a CI variable, not a code
 * change.
 */
const HOSTED_RELAY = (import.meta.env.VITE_RELAY_URL ?? "").trim();
// Node (tests) has no `location`; the value is only used by the browser build.
const DEV_RELAY = import.meta.env.DEV && typeof location !== "undefined"
  ? new URL("relay/probe", location.href.replace(/[?#].*$/, "")).toString()
  : "";
// A dev build only has a relay when Vite serves it; `npm run dev` does, but a
// plain `vitest` build defines DEV with no location and must not produce "".
export const RELAY_URL = import.meta.env.DEV ? DEV_RELAY : HOSTED_RELAY;
/** Build-independent endpoint, used when a caller injects its own fetcher. */
export const DEFAULT_RELAY_URL = HOSTED_RELAY;

export type RelaySection = "dns" | "rdap" | "page" | "reviews" | "threats";

/**
 * Fetches the relay payload for a URL. Returns `undefined` — never throws — so a
 * relay outage degrades to the browser-only checks instead of failing the scan.
 */
export async function fetchRelay(
  target: string,
  options: { signal?: AbortSignal; timeout?: number; section?: RelaySection; fetcher?: typeof fetch; relayUrl?: string } = {}
): Promise<Record<string, unknown> | undefined> {
  const fetchImpl = options.fetcher ?? fetch.bind(globalThis);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("relay timeout")), options.timeout ?? 30_000);
  const onAbort = () => controller.abort(options.signal?.reason);
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const endpoint = options.relayUrl ?? RELAY_URL;
    // An empty endpoint means "this build has no relay" (tests, or a stripped
    // build) — that is not an error, it is the documented no-relay mode.
    if (!endpoint) return undefined;
    const url = new URL(endpoint);
    url.searchParams.set("host", target);
    if (options.section) url.searchParams.set("kind", options.section);
    const response = await fetchImpl(url.toString(), {
      signal: controller.signal,
      headers: { Accept: "application/json" }
    });
    if (!response.ok) return undefined;
    const data = await response.json() as Record<string, unknown>;
    return data && typeof data === "object" ? data : undefined;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Decides whether a failure is worth showing. A blocked or unreachable source is
 * reported as *unavailable* and excluded from scoring; only a source that
 * answered but returned nothing usable is "missing".
 */
export function isUnavailable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /timeout|aborted|network|failed to fetch|load failed|cors|econn|enotfound/i.test(message);
}
