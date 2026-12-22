import { describe, expect, it } from "vitest";

import { dayTitle, groupLedgerByDay } from "./ledger-days";

describe("groupLedgerByDay", () => {
  it("собирает ответы бота за день в одну строку и держит пополнения отдельно", () => {
    const days = groupLedgerByDay([
      { type: "charge", amount_kzt: -40, created_at: "2026-12-22T19:30:00Z" },
      { type: "charge", amount_kzt: -40, created_at: "2026-12-22T10:00:00Z" },
      { type: "topup", amount_kzt: 30000, created_at: "2026-12-22T05:00:00Z" },
      { type: "charge", amount_kzt: -35, created_at: "2026-12-21T12:00:00Z" },
    ]);
    expect(days.map((day) => day.key)).toEqual(["2026-12-23", "2026-12-22", "2026-12-21"]);
    expect(days[1].charges).toEqual({ count: 1, total: -40, last: "2026-12-22T10:00:00Z" });
    expect(days[1].items).toHaveLength(1);
    expect(days[2].charges?.total).toBe(-35);
  });
});

describe("dayTitle", () => {
  const now = new Date("2026-12-23T08:00:00Z");
  it("называет сегодня, вчера и дату", () => {
    expect(dayTitle("2026-12-23", now)).toBe("Сегодня");
    expect(dayTitle("2026-12-22", now)).toBe("Вчера");
    expect(dayTitle("2026-12-01", now)).toBe("1 декабря");
    expect(dayTitle("2025-11-30", now)).toBe("30 ноября 2025 г.");
  });
});
