import { describe, expect, it } from "vitest";

import { buildDome } from "@/components/dome/dome-model";

import { demoRows } from "./dome-demo";

const NOW = new Date("2026-05-07T12:00:00Z").getTime();

describe("demoRows", () => {
  it("на каждом шаге в магазине есть покупатели из разных каналов", () => {
    for (let step = 0; step < 36; step += 1) {
      const rows = demoRows(step, NOW);
      expect(rows.length).toBeGreaterThanOrEqual(6);
      expect(new Set(rows.map((row) => row.channel)).size).toBeGreaterThanOrEqual(3);
    }
  });

  it("покупатель проходит путь от вопроса до выполненного заказа", () => {
    const path = Array.from({ length: 18 }, (_, step) =>
      demoRows(step, NOW).find((row) => row.id === "demo-0"),
    );

    expect(path[2]).toBeUndefined();
    expect(path[3]).toMatchObject({ mode: "bot", lead_status: null });
    expect(path[8]).toMatchObject({ lead_status: "new" });
    expect(path[12]).toMatchObject({ lead_status: "done" });
    expect(path[16]).toBeUndefined();
  });

  it("часть покупателей зовёт человека, часть уходит без заявки", () => {
    const steps = Array.from({ length: 18 }, (_, step) => demoRows(step, NOW));
    const asked = steps.flat().filter((row) => row.id === "demo-3");
    const left = steps.flat().filter((row) => row.id === "demo-2");

    expect(asked.some((row) => row.waiting)).toBe(true);
    expect(asked.at(-1)).toMatchObject({ lead_status: "done", waiting: false });
    expect(left.every((row) => row.lead_status === null)).toBe(true);
  });

  it("годится для шаңырақа: ждущий подписан и посчитан", () => {
    const step = Array.from({ length: 18 }, (_, index) => index).find((index) =>
      demoRows(index, NOW).some((row) => row.waiting),
    );
    const dome = buildDome(demoRows(step ?? 0, NOW), NOW);

    expect(dome.totals.waiting).toBeGreaterThan(0);
    expect(dome.beads.find((bead) => bead.tone === "waiting")?.status).toBe("ждёт вас 4 мин");
  });
});
