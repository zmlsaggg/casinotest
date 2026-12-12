import { describe, expect, it } from "vitest";
// @ts-expect-error — plain ESM sync script
import { parseKahnawake } from "../scripts/sources/kahnawake.mjs";
import fixture from "../scripts/fixtures/kahnawake-table.html?raw";
// @ts-expect-error — plain ESM sync script
import { parseAlderney } from "../scripts/sources/alderney.mjs";
import alderneyFixture from "../scripts/fixtures/alderney-block.html?raw";
import { findLicencesForDomain, buildIndex, EMPTY_REGISTRY, regulatorTier } from "./registry";

type Row = { regulator: string; licensee: string; domains: string[]; status: "active" };

const records = parseKahnawake(fixture) as Row[];

const index = buildIndex({
  ...EMPTY_REGISTRY,
  regulators: [{ code: "KGC", name: "Kahnawà:ke Gaming Commission", jurisdiction: "CA", coverage: "", sourceUrl: "", licenceCount: records.length, status: "synced" }],
  licences: records.map((record, position) => ({ ...record, id: `KGC:${position}`, regulatorName: "Kahnawà:ke Gaming Commission", jurisdiction: "CA", licenceNumber: "", sourceUrl: "https://gamingcommission.ca/" }))
});

describe("Kahnawake permit register", () => {
  it("keeps operator rows and drops the software-provider table", () => {
    expect(records.map((record) => record.licensee)).toEqual(["3-102-939256 SRL", "Bruno Casino N.V.", "Zumo Entertainment Ltd", "Zumo Entertainment Ltd"]);
    expect(records.some((record) => /VSTechnology/.test(record.licensee))).toBe(false);
  });

  it("normalises the approved URL to a bare domain", () => {
    expect(records.find((record) => record.licensee === "Bruno Casino N.V.")!.domains).toEqual(["brunocasino.com"]);
  });

  it("matches a scanned domain to its permit record", () => {
    expect(findLicencesForDomain(index, "b7casino.com")).toHaveLength(1);
    expect(findLicencesForDomain(index, "unlisted.example")).toHaveLength(0);
  });

  it("is a tier-two regulator: a real match, at less weight than a national register", () => {
    expect(regulatorTier("KGC")).toBe(2);
  });
});

describe("Alderney eGambling directory", () => {
  const alderney = parseAlderney(alderneyFixture) as Array<{ licensee: string; domains: string[]; licenceType: string; id: string }>;

  it("splits a company's website list into one record per approved domain", () => {
    const baytree = alderney.filter((row) => row.licensee === "Baytree (Alderney) Limited");
    expect(baytree.map((row) => row.domains[0])).toEqual(["platinumplaycasino.com", "royalvegascasino.com", "alljackpotscasino.com"]);
  });

  it("keeps a company whose website is N/A without inventing a domain", () => {
    const bayroc = alderney.find((row) => row.licensee === "Bayroc (Alderney) Limited")!;
    expect(bayroc.domains).toEqual([]);
  });

  it("records the licence category", () => {
    expect(alderney[0].licenceType).toBe("eGambling licence category 1");
  });

  it("counts as a tier-one regulator", () => {
    expect(regulatorTier("AGCC")).toBe(1);
  });
});
