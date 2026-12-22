import { describe, expect, it } from "vitest";

import {
  calcBody,
  computeCalc,
  countdown,
  decision,
  deadlineDate,
  emptyLine,
  margin,
  overBudget,
  parseMoney,
  readAnalysis,
  scaled,
  splitWords,
  timeLeft,
  validBin,
  withDocuments,
  type CalcDraft,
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

  it("даёт короткий срок для списка", () => {
    expect(timeLeft("2026-12-22T06:20:00Z", NOW)).toEqual({
      value: "20",
      unit: "мин",
      urgent: true,
      over: false,
    });
    expect(timeLeft("2026-12-23T15:00:00Z", NOW)).toMatchObject({ value: "33", unit: "ч" });
    expect(timeLeft("2026-12-27T06:00:00Z", NOW)).toMatchObject({
      value: "5",
      unit: "дн",
      urgent: false,
    });
    expect(timeLeft("2026-12-22T05:00:00Z", NOW)).toMatchObject({ over: true, urgent: false });
    expect(timeLeft(null, NOW)).toBeNull();
    expect(deadlineDate("2026-12-24T15:18:00Z")).toMatch(/24 дек.*20:18/);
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
      documents: [{ text: "Сертификат", quote: null, found: false }],
      risks: [],
    });
    expect(
      readAnalysis({
        requirements: [
          { text: "Плотность 80", quote: "плотность 80 г/м²", found: true },
          { text: "Белизна", quote: null, found: true },
          { quote: "без текста" },
        ],
      })?.requirements,
    ).toEqual([
      { text: "Плотность 80", quote: "плотность 80 г/м²", found: true },
      { text: "Белизна", quote: null, found: false },
    ]);
    expect(readAnalysis(null)).toBeNull();
  });

  it("считает расчёт лота так же, как сервер", () => {
    const draft: CalcDraft = {
      lines: [
        { ...emptyLine("Бумага А4"), quantity: "10", unitCost: "1 500" },
        { ...emptyLine("Ручка"), quantity: "2,5", unitCost: "101" },
      ],
      delivery: "3 000",
      taxes: "1000",
      other: "500",
      margin: "20",
    };
    expect(computeCalc(draft, 25_000)).toEqual({
      lineCosts: [15_000, 253],
      goods: 15_253,
      cost: 19_753,
      offer: 24_692,
      profit: 4_939,
      reserve: 308,
      over: false,
    });
    expect(computeCalc(draft, 20_000)?.over).toBe(true);
    expect(computeCalc({ ...draft, margin: "96" }, null)).toBeNull();
    expect(computeCalc({ ...draft, margin: "33,333" }, null)).toBeNull();
    expect(calcBody(draft).lines[1]).toMatchObject({ quantity: "2.5", unit_cost_kzt: 101 });
    expect(calcBody(draft).margin_percent).toBe("20");
  });

  it("разбирает десятичные числа без float", () => {
    expect(scaled("2,5", 3)).toBe(BigInt(2500));
    expect(scaled("1 000.25", 2)).toBe(BigInt(100025));
    expect(scaled("1.2345", 3)).toBeNull();
    expect(scaled("-1", 2)).toBeNull();
  });

  it("проверяет БИН по контрольной цифре", () => {
    expect(validBin("971240001315")).toBe(true);
    expect(validBin("9712 4000 1315")).toBe(true);
    expect(validBin("971240001316")).toBe(false);
    expect(validBin("000000000000")).toBe(false);
  });

  it("берёт цифры решения из расчёта, а без него — из быстрой оценки", () => {
    const base = { amount_kzt: 1_000_000, our_price_kzt: 900_000, cost_kzt: 720_000, calc: null };
    expect(decision(base as never)).toEqual({
      price: 900_000,
      profit: 180_000,
      percent: 20,
      reserve: 100_000,
      fromCalc: false,
    });
    const calc = { offer_kzt: 1_100_000, cost_kzt: 990_000, profit_kzt: 110_000 };
    expect(decision({ ...base, calc } as never)).toMatchObject({
      price: 1_100_000,
      profit: 110_000,
      percent: 10,
      reserve: -100_000,
      fromCalc: true,
    });
    expect(decision({ ...base, our_price_kzt: null, amount_kzt: null } as never)).toMatchObject({
      price: null,
      profit: null,
      reserve: null,
    });
  });
});
