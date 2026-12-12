import { describe, expect, it } from "vitest";
import { checkGame, type CheckContext } from "./checks";
import { parseSlotUrl, findStudio, brandedGame, gameTitle } from "./slots";
import { EMPTY_REGISTRY, buildIndex, registrableDomain, normalizeHost } from "./registry";

function context(url: string): CheckContext {
  const parsed = new URL(url);
  return {
    url: parsed.toString(),
    hostname: normalizeHost(parsed.hostname),
    root: registrableDomain(parsed.hostname),
    now: Date.now(),
    registry: EMPTY_REGISTRY,
    index: buildIndex(EMPTY_REGISTRY),
    fetcher: (() => Promise.reject(new Error("network disabled in tests"))) as unknown as typeof fetch,
    cache: new Map()
  };
}

describe("slot URL parsing", () => {
  it("treats a bare domain as an operator home page, not a game", () => {
    const home = parseSlotUrl("https://stake.com/");
    expect(home.role).toBe("home");
    expect(home.isGame).toBe(false);
  });

  it("reads a studio out of /slots/netent/sweet-bonanza", () => {
    const slot = parseSlotUrl("https://example.casino/slots/netent/sweet-bonanza");
    expect(slot.isGame).toBe(true);
    expect(slot.provider).toBe("netent");
    expect(slot.game).toBe("sweet-bonanza");
  });

  it("reads a game out of /casino/games/sweet-bonanza without inventing a studio", () => {
    const slot = parseSlotUrl("https://example.casino/casino/games/sweet-bonanza");
    expect(slot.isGame).toBe(true);
    expect(slot.game).toBe("sweet-bonanza");
    expect(findStudio(slot.provider)).toBeUndefined();
  });

  it("resolves studio spellings, not just exact slugs", () => {
    expect(findStudio("play-n-go")?.name).toBe("Play'n GO");
    expect(findStudio("Pragmatic Play")?.name).toBe("Pragmatic Play");
    expect(findStudio("unknownstudio")).toBeUndefined();
  });

  it("labels famous titles with the studio that actually publishes them", () => {
    expect(brandedGame("sweet-bonanza")?.label).toMatch(/Pragmatic/);
    expect(brandedGame("money-train")?.label).toMatch(/Nolimit/);
    expect(brandedGame("generic-game")).toBeUndefined();
    expect(gameTitle("sweet-bonanza")).toBe("Sweet Bonanza");
  });
});

describe("game check: real vs re-skin", () => {
  it("does not penalise a homepage with no game info", () => {
    const result = checkGame(context("https://stake.com/"), { isGameUrl: false });
    expect(result.status).toBe("skipped");
    expect(result.evidence.every((item) => item.weight >= 0)).toBe(true);
  });

  it("credits a known studio named in a game URL", () => {
    const result = checkGame(context("https://stake.com/slots/netent/starburst"), {
      isGameUrl: true, slug: "netent", game: "starburst", mentionsRegulator: true
    });
    expect(result.status).toBe("ok");
    expect(result.evidence.some((item) => item.id === "game.studio" && item.weight > 0)).toBe(true);
  });

  it("treats a real studio with a mis-filed title as a catalogue mix-up, not fraud", () => {
    const result = checkGame(context("https://stake.com/slots/netent/sweet-bonanza"), {
      isGameUrl: true, slug: "netent", game: "sweet-bonanza", mentionsRegulator: true
    });
    const mismatch = result.evidence.find((item) => item.id === "game.mismatch");
    expect(mismatch?.state).toBe("warn");
    expect(mismatch?.weight).toBeGreaterThan(-30);
  });

  it("flags a famous title attributed to a nowhere studio as fake", () => {
    const result = checkGame(context("https://hotskins31.ai/slots/superwin/sweet-bonanza"), {
      isGameUrl: true, slug: "superwin", game: "sweet-bonanza", mentionsRegulator: false,
      brands: ["Hotskins"]
    });
    expect(result.status).toBe("fail");
    expect(result.evidence.find((item) => item.id === "game.mismatch")?.weight).toBeLessThanOrEqual(-30);
  });

  it("flags an unlicensed slot page as an unvouched clone", () => {
    const result = checkGame(context("https://hotskins31.ai/play/lucky-spins"), {
      isGameUrl: true, slug: "lucky-spins", game: "lucky-spins", mentionsRegulator: false, brands: []
    });
    expect(result.evidence.some((item) => item.id === "game.clone" && item.state === "fail")).toBe(true);
  });

  it("keeps a licensed operator's slot page out of the fake band", () => {
    const result = checkGame(context("https://stake.com/casino/games/gates-of-olympus"), {
      isGameUrl: true, game: "gates-of-olympus", mentionsRegulator: true, brands: ["Stake"]
    });
    expect(result.status).not.toBe("fail");
    expect(result.evidence.some((item) => item.id === "game.clone")).toBe(false);
  });
});

describe("clone profile", () => {
  const base = { id: "rdap", label: "Domain registration (RDAP)", status: "warn" as const, summary: "", evidence: [{ id: "rdap.created", checkId: "rdap", state: "warn" as const, source: "network" as const, weight: -12, checkedAt: "", label: "Domain registered recently", detail: "" }] };
  const licenceNone = { id: "licence", label: "Licence", status: "info" as const, summary: "", evidence: [] };
  const publisherNone = { id: "publisher", label: "Publisher", status: "ok" as const, summary: "", evidence: [{ id: "publisher.nolicence", checkId: "publisher", state: "info" as const, source: "structural" as const, weight: 0, checkedAt: "", label: "", detail: "" }] };
  const catalogNone = { id: "catalog", label: "Catalogue", status: "info" as const, summary: "", evidence: [{ id: "catalog.none", checkId: "catalog", state: "info" as const, source: "independent" as const, weight: 0, checkedAt: "", label: "", detail: "" }] };

  it("names the clone pattern when several weak signals agree", async () => {
    const { checkProfile } = await import("./checks");
    const result = checkProfile(context("https://hotskins31.ai/play/lucky-spins"), [base, licenceNone, publisherNone, catalogNone], { isGameUrl: true });
    const item = result.evidence.find((entry) => entry.id === "profile.clone");
    expect(result.status).toBe("fail");
    expect(item?.detail).toMatch(/name with a number/);
    expect(item?.detail).toMatch(/registered weeks ago/);
  });

  it("stays quiet for an established operator with a licence", async () => {
    const { checkProfile } = await import("./checks");
    const withLicence = { ...licenceNone, evidence: [{ id: "licence.A", checkId: "licence", state: "ok" as const, source: "registry" as const, weight: 52, checkedAt: "", label: "", detail: "" }] };
    const result = checkProfile(context("https://stake.com/"), [withLicence], { isGameUrl: false });
    expect(result.status).toBe("info");
    expect(result.evidence).toHaveLength(0);
  });
});

describe("the sneket.net complaint, encoded as tests", () => {
  it("does not let an unread page count as 'no licence'", async () => {
    const { checkGame } = await import("./checks");
    const unread = checkGame(context("https://example-clone.ai/slots/superwin/sweet-bonanza"), {
      isGameUrl: true, slug: "superwin", game: "sweet-bonanza", mentionsRegulator: undefined
    });
    // A famous title under an invented studio is still decisive…
    expect(unread.status).toBe("fail");
    // …but the softer clone rule must not fire on "unknown".
    expect(unread.evidence.some((item) => item.id === "game.clone")).toBe(false);
  });

  it("puts poor published ratings below the three independent-family floor", async () => {
    const { summariseReputation } = await import("./reputation");
    const summary = summariseReputation([
      { id: "trustpilot", name: "Trustpilot", ok: true, rating: 28, reviewCount: 214, themes: ["withdrawal / payout complaints"], positiveThemes: [] },
      { id: "scamadviser", name: "ScamAdviser", ok: true, rating: 12, themes: ["fraud allegations"], positiveThemes: [] }
    ], "hotskins31.ai");
    expect(summary.negative).toBeGreaterThan(0);
    expect(summary.sentiment).toBeLessThan(0);
  });
});

describe("reviews without a backend (public reader output)", () => {
  it("reads Trustpilot's score from the reader title line", async () => {
    const { reviewFromText } = await import("./reputation");
    const text = [
      "Title: Stake is rated \"Great\" with 3.9 / 5 on Trustpilot",
      "URL Source: https://www.trustpilot.com/review/stake.com",
      "Based on 32,148 reviews",
      "Players praise fast withdrawals and good support."
    ].join("\n");
    const source = reviewFromText("trustpilot", "Trustpilot", "https://www.trustpilot.com/review/stake.com", text);
    expect(source.ok).toBe(true);
    expect(source.rating).toBe(78);
    expect(source.reviewCount).toBe(32148);
  });

  it("reads a trust score percentage and keeps the negative themes", async () => {
    const { reviewFromText } = await import("./reputation");
    const text = [
      "Title: hotskins31.ai Reviews | check if the site is a scam",
      "Trust Score: 12% - this website may be a scam",
      "Users report withdrawal problems and a blocked account."
    ].join("\n");
    const source = reviewFromText("scamadviser", "ScamAdviser", "https://www.scamadviser.com/check-website/hotskins31.ai", text);
    expect(source.rating).toBe(12);
    expect(source.themes?.length).toBeGreaterThan(0);
    expect(source.sentiment).toBe("negative");
  });

  it("refuses to invent a rating when the page has none", async () => {
    const { reviewFromText } = await import("./reputation");
    const source = reviewFromText("casino-guru", "Casino Guru", "https://casino.guru/x", "Title: TOP 10 Online Casinos 2026\nSome marketing copy.");
    expect(source.ok).toBe(false);
    expect(source.rating).toBeUndefined();
  });

  it("strips the reader's own metadata labels from the page title", async () => {
    const { readPage } = await import("./page-reader");
    // Verbatim shape of r.jina.ai output, as captured by the live scan: the text
    // body begins with "Title:" and "URL Source:" lines, not with content.
    const readerText = [
      "Title: Stake: Online Casino & Sports Betting - Play & Bet Online",
      "URL Source: https://stake.com/",
      "Markdown Content:",
      "Stake is a licensed casino operator. Powered by Stake Engine. 18+. Gamble responsibly."
    ].join("\n");
    const fetcher = (() => Promise.resolve(new Response(readerText, { status: 200 }))) as unknown as typeof fetch;
    const read = await readPage("https://stake.com/", { fetcher, html: "" });
    expect(read.title).toBe("Stake: Online Casino & Sports Betting - Play & Bet Online");
    expect(read.operatorName).toBe("Stake");
  });

  it("extracts a page title from reader output so the clone profile can use it", async () => {
    const { readPage } = await import("./page-reader");
    const html = `<!doctype html><html><head><title>HOTSKINS – the best winnings are only here!</title></head><body><div id="app"></div><h1>Lucky Spins</h1><p>Hundreds of slots, welcome bonus, free spins, live casino tables and instant withdrawals for every player.</p><script src="/static/app.js"></script></body></html>`;
    const read = await readPage("https://hotskins31.ai/", { html, fetcher: (() => Promise.reject(new Error("offline"))) as unknown as typeof fetch });
    // The relay/direct HTML path returns the parsed title; that is what the clone
    // profile compares against the domain.
    expect(read.title).toMatch(/HOTSKINS/);
    expect(read.data.method).toBe("direct");
  });
});
