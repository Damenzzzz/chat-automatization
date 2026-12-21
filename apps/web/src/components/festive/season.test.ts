import { describe, expect, it } from "vitest";

import { comingYear, isSeason, resolveFestive } from "./season";

describe("новогодний сезон", () => {
  it("идёт с 10 декабря по 14 января", () => {
    expect(isSeason(new Date(2026, 11, 9))).toBe(false);
    expect(isSeason(new Date(2026, 11, 10))).toBe(true);
    expect(isSeason(new Date(2027, 0, 14))).toBe(true);
    expect(isSeason(new Date(2027, 0, 15))).toBe(false);
  });

  it("включён сам, выключается выбором и не живёт вне сезона", () => {
    const december = new Date(2026, 11, 22);
    expect(resolveFestive(null, december)).toBe(true);
    expect(resolveFestive("off", december)).toBe(false);
    expect(resolveFestive("on", new Date(2026, 5, 1))).toBe(false);
  });

  it("считает год, который встречаем", () => {
    expect(comingYear(new Date(2026, 11, 22))).toBe(2027);
    expect(comingYear(new Date(2027, 0, 3))).toBe(2027);
  });
});
