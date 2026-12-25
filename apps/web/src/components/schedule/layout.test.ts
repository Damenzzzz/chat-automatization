import { describe, expect, it } from "vitest";

import {
  addDays,
  clock,
  daySummary,
  dayTimeline,
  freeSpans,
  longDayTitle,
  plural,
  spanText,
  dayRange,
  openHours,
  overlaps,
  placeInColumn,
  weekday,
  weekOf,
  workHours,
  type Appointment,
  type Staff,
} from "./layout";

const DAY = "2026-12-23"; // среда

function staff(overrides: Partial<Staff> = {}): Staff {
  return {
    id: "s1",
    name: "Айгуль",
    is_active: true,
    position: 0,
    product_ids: [],
    hours: [
      { weekday: 2, start: "14:00:00", end: "18:00:00" },
      { weekday: 2, start: "10:00:00", end: "13:00:00" },
    ],
    exceptions: [],
    ...overrides,
  };
}

function visit(start: string, end: string, overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: `${start}-${end}`,
    number: "1a2b3c4d",
    staff_id: "s1",
    product_id: null,
    service_name: "Стрижка",
    customer_name: null,
    customer_phone: null,
    note: null,
    day: DAY,
    start,
    end,
    starts_at: `${DAY}T${start}:00+05:00`,
    ends_at: `${DAY}T${end}:00+05:00`,
    status: "booked",
    created_by: "bot",
    conversation_id: null,
    lead_id: null,
    customer_id: null,
    ...overrides,
  };
}

describe("даты", () => {
  it("считает день недели с понедельника и неделю", () => {
    expect(weekday(DAY)).toBe(2);
    expect(weekOf(DAY)[0]).toBe("2026-12-21");
    expect(weekOf(DAY)[6]).toBe("2026-12-27");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("рабочие часы", () => {
  it("сортирует отрезки и учитывает перерыв", () => {
    expect(workHours(staff(), DAY)).toEqual([
      [600, 780],
      [840, 1080],
    ]);
    expect(workHours(staff(), addDays(DAY, 1))).toEqual([]);
  });

  it("выходной важнее особых часов, особые часы заменяют график", () => {
    const special = { id: "e1", day_from: DAY, day_to: DAY, start: "09:00:00", end: "11:00:00" };
    expect(workHours(staff({ exceptions: [special] }), DAY)).toEqual([[540, 660]]);
    const vacation = { id: "e2", day_from: "2026-12-20", day_to: "2026-12-25" };
    expect(workHours(staff({ exceptions: [special, vacation] }), DAY)).toEqual([]);
  });
});

describe("сетка дня", () => {
  it("берёт границы по часам работы и записям вне них", () => {
    expect(dayRange([staff()], [], DAY)).toEqual({ from: 600, to: 1080 });
    expect(dayRange([staff()], [visit("19:30", "20:15")], DAY)).toEqual({ from: 600, to: 1260 });
    expect(dayRange([], [], DAY)).toEqual({ from: 540, to: 1200 });
  });

  it("ставит пересекающиеся записи в соседние дорожки", () => {
    const range = { from: 600, to: 1080 };
    const placed = placeInColumn(
      [
        visit("12:00", "13:00"),
        visit("10:00", "11:00"),
        visit("10:30", "11:30", { status: "cancelled" }),
      ],
      range,
    );
    const byStart = Object.fromEntries(placed.map((p) => [p.item.start, p]));
    expect(byStart["10:00"]).toMatchObject({ lane: 0, lanes: 2, top: 0 });
    expect(byStart["10:30"]).toMatchObject({ lane: 1, lanes: 2 });
    expect(byStart["12:00"]).toMatchObject({ lane: 0, lanes: 1 });
    expect(byStart["12:00"].height).toBeCloseTo(60 / 480);
  });

  it("находит пересечения и свободные часы", () => {
    expect(overlaps(visit("10:00", "11:00"), visit("10:59", "12:00"))).toBe(true);
    expect(overlaps(visit("10:00", "11:00"), visit("11:00", "12:00"))).toBe(false);
    const busy = [visit("10:30", "11:15"), visit("15:00", "16:00", { status: "cancelled" })];
    expect(openHours(staff(), busy, DAY, { from: 600, to: 1080 })).toEqual([
      720, 840, 900, 960, 1020,
    ]);
  });
});

describe("сводка и лента дня", () => {
  it("находит свободные окна между записями", () => {
    const items = [visit("11:00", "12:00"), visit("15:00", "16:00", { status: "cancelled" })];
    expect(freeSpans(staff(), items, DAY)).toEqual([
      [600, 660],
      [720, 780],
      [840, 1080],
    ]);
  });

  it("строит ленту мастера по порядку", () => {
    const line = dayTimeline(staff(), [visit("11:00", "12:00")], DAY);
    expect(line.map((s) => (s.kind === "visit" ? s.item.start : clock(s.from)))).toEqual([
      "10:00",
      "11:00",
      "12:00",
      "14:00",
    ]);
  });

  it("считает визиты, ждущих и свободное время", () => {
    const items = [
      visit("12:00", "13:00", { status: "pending" }),
      visit("10:00", "11:00"),
      visit("15:00", "16:00", { status: "cancelled" }),
    ];
    const summary = daySummary([staff(), staff({ id: "s2", is_active: false })], items, DAY);
    expect(summary.visits).toBe(2);
    expect(summary.pending.map((item) => item.start)).toEqual(["12:00"]);
    expect(summary.freeMinutes).toBe(5 * 60);
  });

  it("пишет день и длительность словами", () => {
    expect(longDayTitle(DAY)).toBe("Среда, 23 декабря");
    expect(spanText(150)).toBe("2 ч 30 мин");
    expect(spanText(45)).toBe("45 мин");
    expect(plural(3, ["визит", "визита", "визитов"])).toBe("визита");
    expect(plural(11, ["визит", "визита", "визитов"])).toBe("визитов");
  });
});
