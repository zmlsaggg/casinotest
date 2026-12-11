import { describe, expect, it } from "vitest";
import { importUkgcBusinessRegister } from "./ukgc-csv";

const files = [
  { name: "businesses.csv", text: "Account Number,Account Name\n123,Example Holdings Ltd\n" },
  { name: "licences.csv", text: "Account Number,Licence Number,Licence Type,Activity,Licence Status\n123,LIC-123,Remote,Casino,Active\n" },
  { name: "domains.csv", text: "Account Number,Domain Name,Domain Name Status\n123,example.test,Active\n123,old.example.test,Inactive\n" },
  { name: "trading.csv", text: "Account Number,Trading Name,Trading Name Status\n123,Example Casino,Active\n123,Old Casino,Inactive\n" }
];

describe("UKGC CSV import", () => {
  it("joins the four official register exports by account number", () => {
    const dataset = importUkgcBusinessRegister(files, "2026-12-10");
    expect(dataset.operators).toHaveLength(1);
    expect(dataset.operators[0]).toMatchObject({
      name: "Example Holdings Ltd",
      tradingNames: ["Example Casino"],
      domains: ["example.test"],
      licenseNumber: "LIC-123",
      regulator: "UK Gambling Commission",
      status: "active",
      permittedActivities: ["Remote Casino"]
    });
    expect(dataset.updatedAt).toBe("2026-12-10");
    expect(dataset.games).toEqual([]);
  });

  it("handles quoted commas, escaped quotes, and a UTF-8 BOM", () => {
    const quoted = [
      { name: "businesses.csv", text: "\uFEFFAccount Number,Account Name\n123,\"Example, \"\"Holdings\"\" Ltd\"\n" },
      ...files.slice(1)
    ];
    expect(importUkgcBusinessRegister(quoted, "2026-12-10").operators[0].name).toBe('Example, "Holdings" Ltd');
  });

  it("does not include inactive domains or trading names", () => {
    const dataset = importUkgcBusinessRegister(files, "2026-12-10");
    expect(dataset.operators[0].domains).not.toContain("old.example.test");
    expect(dataset.operators[0].tradingNames).not.toContain("Old Casino");
  });

  it("maps suspended and revoked licence statuses conservatively", () => {
    const suspended = files.map((file) => file.name === "licences.csv"
      ? { ...file, text: file.text.replace("Active", "Suspended") } : file);
    expect(importUkgcBusinessRegister(suspended, "2026-12-10").operators[0].status).toBe("suspended");
    const revoked = files.map((file) => file.name === "licences.csv"
      ? { ...file, text: file.text.replace("Active", "Revoked") } : file);
    expect(importUkgcBusinessRegister(revoked, "2026-12-10").operators[0].status).toBe("revoked");
  });

  it("requires all four exports and the source register update date", () => {
    expect(() => importUkgcBusinessRegister(files.slice(0, 3), "2026-12-10")).toThrow(/Missing/);
    expect(() => importUkgcBusinessRegister(files, "not-a-date")).toThrow(/Last updated/);
  });
});
