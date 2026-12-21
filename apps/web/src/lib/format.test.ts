import { afterEach, describe, expect, it, vi } from "vitest";

import {
  clock,
  count,
  fullDate,
  money,
  plural,
  shortDay,
  waitedFor,
  whenShort,
  dollars,
} from "./format";

describe("money", () => {
  it("показывает заглушку при отсутствии цены", () => {
    expect(money(null)).toBe("нет цены");
    expect(money(undefined)).toBe("нет цены");
  });

  it("форматирует ноль и суммы с разделителем тысяч и символом тенге", () => {
    expect(money(0)).toBe("0\u00a0₸");
    expect(money(1500)).toBe("1\u00a0500\u00a0₸");
    expect(money(1250000)).toBe("1\u00a0250\u00a0000\u00a0₸");
    expect(money(-500)).toBe("-500\u00a0₸");
  });
});

describe("count", () => {
  it("форматирует целые числа по локали ru-RU", () => {
    expect(count(0)).toBe("0");
    expect(count(999)).toBe("999");
    expect(count(12345)).toBe("12\u00a0345");
  });
});

describe("даты и время в UTC", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("форматирует время, короткую дату и полную дату", () => {
    const iso = "2026-05-07T09:05:00Z";
    expect(clock(iso)).toBe("09:05");
    expect(shortDay(iso)).toMatch(/7\s+мая/);
    expect(fullDate(iso)).toContain("7 мая");
    expect(fullDate(iso)).toContain("09:05");
  });

  it("whenShort возвращает пустую строку для пустого значения", () => {
    expect(whenShort(null)).toBe("");
    expect(whenShort(undefined)).toBe("");
    expect(whenShort("")).toBe("");
  });

  it("whenShort показывает время для сегодняшнего дня и дату для другого дня или года", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-05-10T14:00:00Z"));

    expect(whenShort("2026-05-10T08:05:00Z")).toBe("08:05");
    expect(whenShort("2026-05-09T23:59:00Z")).toBe(shortDay("2026-05-09T23:59:00Z"));
    expect(whenShort("2025-05-10T08:05:00Z")).toBe(shortDay("2025-05-10T08:05:00Z"));
  });
});

describe("plural", () => {
  it("выбирает форму для 1, 2–4, 5–20, нуля и отрицательных чисел", () => {
    const forms = ["товар", "товара", "товаров"] as const;
    expect(plural(0, ...forms)).toBe("товаров");
    expect(plural(1, ...forms)).toBe("товар");
    expect(plural(2, ...forms)).toBe("товара");
    expect(plural(4, ...forms)).toBe("товара");
    expect(plural(5, ...forms)).toBe("товаров");
    expect(plural(11, ...forms)).toBe("товаров");
    expect(plural(14, ...forms)).toBe("товаров");
    expect(plural(21, ...forms)).toBe("товар");
    expect(plural(24, ...forms)).toBe("товара");
    expect(plural(112, ...forms)).toBe("товаров");
    expect(plural(-1, ...forms)).toBe("товар");
    expect(plural(-3, ...forms)).toBe("товара");
    expect(plural(-11, ...forms)).toBe("товаров");
  });
});

describe("waitedFor", () => {
  const now = Date.UTC(2026, 4, 10, 12, 0, 0);

  it("возвращает пустую строку при отсутствии даты", () => {
    expect(waitedFor(null, now)).toBe("");
    expect(waitedFor(undefined, now)).toBe("");
    expect(waitedFor("", now)).toBe("");
  });

  it("обрабатывает границы минут, часов, дней и время в будущем", () => {
    expect(waitedFor(new Date(now + 60_000).toISOString(), now)).toBe("только что");
    expect(waitedFor(new Date(now - 59_000).toISOString(), now)).toBe("только что");
    expect(waitedFor(new Date(now - 60_000).toISOString(), now)).toBe("1 мин");
    expect(waitedFor(new Date(now - 59 * 60_000).toISOString(), now)).toBe("59 мин");
    expect(waitedFor(new Date(now - 60 * 60_000).toISOString(), now)).toBe("1 ч");
    expect(waitedFor(new Date(now - 23 * 3600_000).toISOString(), now)).toBe("23 ч");
    expect(waitedFor(new Date(now - 24 * 3600_000).toISOString(), now)).toBe("1 дн");
    expect(waitedFor(new Date(now - 72 * 3600_000).toISOString(), now)).toBe("3 дн");
  });
});

it("себестоимость в долларах округляется до центов", () => {
  expect(dollars("0.012345")).toBe("0,01\u00a0$");
  expect(dollars("-3.500000")).toBe("−3,50\u00a0$");
  expect(dollars("-0.000960")).toBe("0,00\u00a0$");
});
