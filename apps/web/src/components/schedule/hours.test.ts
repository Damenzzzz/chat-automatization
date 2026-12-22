import { describe, expect, it } from "vitest";

import { dayError, hoursSummary, toDrafts, toHours } from "./hours";
import { WEEKDAYS } from "./layout";

describe("график мастера", () => {
  it("переводит часы с перерывом в форму и обратно", () => {
    const hours = [
      { weekday: 0, start: "14:00:00", end: "19:00:00" },
      { weekday: 0, start: "10:00:00", end: "13:00:00" },
      { weekday: 1, start: "10:00:00", end: "19:00:00" },
    ];
    const drafts = toDrafts(hours);
    expect(drafts[0]).toEqual({
      on: true,
      start: "10:00",
      end: "19:00",
      breakStart: "13:00",
      breakEnd: "14:00",
    });
    expect(drafts[6].on).toBe(false);
    expect(toHours(drafts)).toEqual([
      { weekday: 0, start: "10:00", end: "13:00" },
      { weekday: 0, start: "14:00", end: "19:00" },
      { weekday: 1, start: "10:00", end: "19:00" },
    ]);
  });

  it("проверяет перерыв и порядок часов", () => {
    const day = { on: true, start: "10:00", end: "19:00", breakStart: "", breakEnd: "" };
    expect(dayError(day)).toBeNull();
    expect(dayError({ ...day, end: "09:00" })).toMatch(/раньше/);
    expect(dayError({ ...day, breakStart: "13:00" })).toMatch(/начало и конец/);
    expect(dayError({ ...day, breakStart: "13:00", breakEnd: "20:00" })).toMatch(/внутри/);
    expect(dayError({ ...day, on: false, end: "09:00" })).toBeNull();
  });

  it("кратко подписывает график", () => {
    const week = [0, 1, 2, 3, 4].map((weekday) => ({ weekday, start: "10:00", end: "19:00" }));
    const saturday = { weekday: 5, start: "11:00", end: "16:00" };
    expect(hoursSummary([...week, saturday], WEEKDAYS)).toBe("Пн–Пт 10:00–19:00, Сб 11:00–16:00");
    expect(hoursSummary([], WEEKDAYS)).toBe("График не задан");
  });
});
