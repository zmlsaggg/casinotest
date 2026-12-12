/**
 * The shipped bundle must not depend on a backend.
 *
 * The user is deleting the Supabase project, so the site has to build clean with
 * no relay URL baked in. This pins the contract: an empty/unset build variable
 * means "no relay", and the scan still produces a report instead of failing.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_RELAY_URL, fetchRelay } from "./network";

describe("no-backend build", () => {
  it("has no hosted relay URL when VITE_RELAY_URL is unset", () => {
    // vitest defines no VITE_RELAY_URL, which is exactly how pages.yml builds.
    expect(DEFAULT_RELAY_URL).toBe("");
  });

  it("treats an empty relay endpoint as 'no relay', not as an error", async () => {
    const result = await fetchRelay("https://stake.com", { relayUrl: "" });
    expect(result).toBeUndefined();
  });
});
