import { describe, expect, it } from "vitest";
import { filterCoins } from "./search";

const names: Record<string, string> = { BTC: "Bitcoin", BCH: "Bitcoin Cash", ETH: "Ethereum", DOGE: "Dogecoin", PEPE: "Pepe" };

describe("filterCoins", () => {
  it("empty query → all coins in order", () => expect(filterCoins("", names)).toHaveLength(20));
  it("matches symbol case-insensitively, exact symbol first", () => {
    expect(filterCoins("bch", names).map((c) => c.id)).toEqual(["BCH"]);
    expect(filterCoins("bitcoin", names).map((c) => c.id)).toEqual(["BTC", "BCH"]);
  });
  it("symbol prefix before name match", () => expect(filterCoins("do", names).map((c) => c.id)[0]).toBe("DOGE"));
  it("trims spaces, nothing found → empty", () => {
    expect(filterCoins("  eth ", names).map((c) => c.id)).toEqual(["ETH"]);
    expect(filterCoins("zzz", names)).toEqual([]);
  });
});
