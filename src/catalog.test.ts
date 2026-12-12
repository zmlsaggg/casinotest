import { describe, expect, it } from "vitest";
// @ts-expect-error — plain ESM sync script, exercised through its exported parser
import { parseCards } from "../scripts/sync-catalog.mjs";
import fixture from "../scripts/fixtures/casinoru-index-card.html?raw";

type Card = {
  slug: string; name: string; url: string; rating?: number;
  portalRating?: number; userRating?: number; reviews?: number;
  licenceHint?: string | null; bonusHint?: string;
};

const cards = parseCards(fixture) as Card[];

describe("casino.ru catalogue parser", () => {
  it("reads one card per operator, not menu or blog links", () => {
    expect(cards).toHaveLength(2);
    const slugs = cards.map((card) => card.slug).sort();
    expect(slugs).toEqual(["casino-volk", "pokerdom-casino"]);
  });

  it("extracts the operator name from the card title, not the anchor label", () => {
    const pokerdom = cards.find((card) => card.slug === "pokerdom-casino")!;
    expect(pokerdom.name).toBe("Покердом");
    expect(pokerdom.url).toBe("https://casino.ru/pokerdom-casino/");
  });

  it("normalises the portal and player ratings to the app's 0-100 scale", () => {
    const pokerdom = cards.find((card) => card.slug === "pokerdom-casino")!;
    const volk = cards.find((card) => card.slug === "casino-volk")!;
    expect(pokerdom.portalRating).toBe(100);
    expect(pokerdom.userRating).toBe(100);
    expect(volk.portalRating).toBe(96);
    expect(volk.userRating).toBe(92);
    // The headline rating is the portal's own, matching how the catalogue ranks.
    expect(volk.rating).toBe(96);
  });

  it("reads the review count out of the comments link", () => {
    expect(cards.find((card) => card.slug === "pokerdom-casino")!.reviews).toBe(440);
  });

  it("keeps the licence note as a catalogue claim, mapped to a readable regulator", () => {
    expect(cards.find((card) => card.slug === "pokerdom-casino")!.licenceHint).toBeNull();
    expect(cards.find((card) => card.slug === "casino-volk")!.licenceHint).toBe("Anjouan");
  });

  it("strips the promo code from the advertised bonus", () => {
    expect(cards.find((card) => card.slug === "casino-volk")!.bonusHint).toBe("600 FS и 100%");
  });
});

import { findCatalogEntry, checkCatalog } from "./checks";

describe("catalogue lookup across alphabets", () => {
  const dataset = {
    entries: [
      { slug: "pokerdom-casino", name: "Покердом", url: "https://casino.ru/pokerdom-casino/", rating: 100 },
      { slug: "casino-volk", name: "Volk", url: "https://casino.ru/casino-volk/", rating: 96, licenceHint: "Anjouan" }
    ]
  };

  it("matches a Cyrillic catalogue name to the Latin domain", () => {
    expect(findCatalogEntry(dataset, "pokerdom.com")?.slug).toBe("pokerdom-casino");
  });

  it("matches a long Latin brand without a false positive", () => {
    expect(findCatalogEntry(dataset, "volk.casino")?.slug).toBe("casino-volk");
    expect(findCatalogEntry(dataset, "unrelatedbrand.com")).toBeUndefined();
  });

  it("never turns a catalogue licence claim into licence evidence", () => {
    const entry = findCatalogEntry(dataset, "volk.casino")!;
    const result = checkCatalog({} as never, entry);
    const claim = result.evidence.find((item) => item.id === "catalog.licence-claim");
    expect(claim?.label).toContain("catalogue claim");
    // The claim carries no weight: the register check stays authoritative.
    expect(claim?.weight).toBe(0);
    expect(result.evidence.some((item) => item.id === "catalog.licensed")).toBe(false);
  });
});

import { SCAN_CHECK_IDS } from "./verify";

describe("scan plan", () => {
  it("announces every check it will run, with no duplicates", () => {
    expect(new Set(SCAN_CHECK_IDS).size).toBe(SCAN_CHECK_IDS.length);
    expect(SCAN_CHECK_IDS).toEqual(expect.arrayContaining(["licence", "catalog", "warnings", "threat", "publisher"]));
    expect(SCAN_CHECK_IDS.length).toBeGreaterThanOrEqual(12);
  });
});
