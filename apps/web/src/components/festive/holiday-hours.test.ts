import { describe, expect, it } from "vitest";

import { holidayDays, holidayText, hoursError } from "./holiday-hours";

describe("праздничный график", () => {
  it("превращает выбор в текст для бота", () => {
    const days = holidayDays(2027);
    days[0] = { ...days[0], mode: "hours", from: "09:00", to: "16:00" };
    const text = holidayText(2027, days, "  Доставка 31 декабря до 15:00.  ");
    expect(text).toContain("31 декабря");
    expect(text).toContain("2026: работаем с 09:00 до 16:00.");
    expect(text).toMatch(/1 января.* 2027: не работаем\./);
    expect(text).toMatch(/7 января.* 2027: работаем по обычному графику\./);
    expect(text.endsWith("Доставка 31 декабря до 15:00.")).toBe(true);
  });

  it("не принимает конец дня раньше начала", () => {
    const day = holidayDays(2027)[0];
    expect(hoursError({ ...day, mode: "hours", from: "18:00", to: "10:00" })).toBe(
      "Конец дня должен быть позже начала.",
    );
    expect(hoursError({ ...day, mode: "closed", from: "18:00", to: "10:00" })).toBeNull();
  });
});
