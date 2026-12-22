import { describe, expect, it } from "vitest";

import { groupLeads, leadGroup, nextStep } from "./use-lead";

const past = "2020-01-01T10:00:00Z";
const future = "2999-01-01T10:00:00Z";

describe("доска заявок", () => {
  it("ставит просроченные напоминания выше новых, закрытые в конец", () => {
    const rows = [
      { id: "done", status: "done", remind_at: null },
      { id: "work", status: "in_progress", remind_at: future },
      { id: "fresh", status: "new", remind_at: null },
      { id: "late", status: "in_progress", remind_at: past },
      { id: "gone", status: "cancelled", remind_at: past },
    ];
    expect(groupLeads(rows).map(({ group, rows }) => [group, rows.map((lead) => lead.id)])).toEqual(
      [
        ["overdue", ["late"]],
        ["new", ["fresh"]],
        ["in_progress", ["work"]],
        ["closed", ["done", "gone"]],
      ],
    );
    expect(leadGroup({ status: "cancelled", remind_at: past })).toBe("closed");
  });

  it("предлагает следующий шаг только открытой заявке", () => {
    expect(nextStep("new")).toEqual({ status: "in_progress", label: "Взять в работу" });
    expect(nextStep("in_progress")?.status).toBe("done");
    expect(nextStep("done")).toBeNull();
  });
});
