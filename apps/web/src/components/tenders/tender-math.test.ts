import { describe, expect, it } from "vitest";

import {
  countdown,
  margin,
  overBudget,
  parseMoney,
  readAnalysis,
  splitWords,
  withDocuments,
} from "./tender-math";

const NOW = Date.parse("2026-12-22T06:00:00Z");

describe("tender math", () => {
  it("считает маржу от нашей цены", () => {
    expect(margin(850_000, 700_000)).toEqual({ kzt: 150_000, percent: 17.6 });
    expect(margin(500, 600)).toEqual({ kzt: -100, percent: -20 });
    expect(margin(null, 100)).toBeNull();
    expect(margin(0, 0)).toEqual({ kzt: 0, percent: null });
  });

  it("замечает цену выше суммы лота", () => {
    expect(overBudget(1_100_000, 1_000_000)).toBe(100_000);
    expect(overBudget(1_000_000, 1_000_000)).toBeNull();
    expect(overBudget(5, null)).toBeNull();
  });

  it("показывает обратный отсчёт", () => {
    expect(countdown("2026-12-22T06:30:00Z", NOW)).toEqual({
      text: "Осталось 30 мин",
      urgent: true,
      over: false,
    });
    expect(countdown("2026-12-22T09:15:00Z", NOW)?.text).toBe("Осталось 3 ч 15 мин");
    expect(countdown("2026-12-27T08:00:00Z", NOW)).toEqual({
      text: "Осталось 5 дн 2 ч",
      urgent: false,
      over: false,
    });
    expect(countdown("2026-12-21T06:00:00Z", NOW)?.over).toBe(true);
    expect(countdown(null, NOW)).toBeNull();
  });

  it("дописывает документы в чек-лист без повторов", () => {
    const list = [{ text: "Справка о налогах", done: true }];
    expect(withDocuments(list, ["справка о налогах", " Сертификат ", "Сертификат", ""])).toEqual([
      { text: "Справка о налогах", done: true },
      { text: "Сертификат", done: false },
    ]);
  });

  it("разбирает слова и суммы", () => {
    expect(splitWords("бумага, Бумага\nкартон;  офисная  бумага ")).toEqual([
      "бумага",
      "картон",
      "офисная бумага",
    ]);
    expect(parseMoney("1 250 000 ₸")).toBe(1_250_000);
    expect(parseMoney("")).toBeNull();
  });

  it("читает разбор без лишних полей", () => {
    expect(readAnalysis({ summary: "Нужна бумага", documents: ["Сертификат", 5] })).toMatchObject({
      summary: "Нужна бумага",
      documents: ["Сертификат"],
      risks: [],
    });
    expect(readAnalysis(null)).toBeNull();
  });
});
