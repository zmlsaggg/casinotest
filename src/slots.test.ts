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
