import { describe, expect, it } from "vitest";
import { formatAge, formatCompactUsd, formatPrice } from "./format";

const nb = (s: string) => s.replace(/[\u00a0\u202f]/g, " ");

describe("formatPrice", () => {
  it("keeps cents for big prices", () => expect(nb(formatPrice(45929.53))).toBe("45 929,53"));
  it("keeps 4 significant digits for tiny prices", () => expect(formatPrice(0.0000123456)).toBe("0,00001235"));
  it("keeps 4 decimals around 1", () => expect(formatPrice(1.23456)).toBe("1,2346"));
  it("cents between 10 and 1000", () => expect(formatPrice(57.65)).toBe("57,65"));
  it("dash for null", () => expect(formatPrice(null)).toBe("—"));
});

describe("formatCompactUsd", () => {
  it("billions", () => expect(nb(formatCompactUsd(1_447_240_285))).toBe("1,45 млрд $"));
  it("millions", () => expect(nb(formatCompactUsd(320_400_000))).toBe("320,4 млн $"));
  it("null", () => expect(formatCompactUsd(null)).toBe("—"));
});

describe("formatAge", () => {
  it("seconds", () => expect(formatAge(0, 3_000)).toBe("3 сек"));
  it("minutes", () => expect(formatAge(0, 125_000)).toBe("2 мин"));
  it("hours", () => expect(formatAge(0, 3_700_000)).toBe("1 ч"));
});
