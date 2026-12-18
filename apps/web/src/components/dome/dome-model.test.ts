import { describe, expect, it } from "vitest";

import { MAX_BEADS, POLES_PER_SECTOR, buildDome } from "./dome-model";

const NOW = new Date("2026-05-07T12:00:00Z").getTime();

function row(id: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    channel: "whatsapp",
    customer_name: "Айгерим",
    customer_phone: null,
    mode: "bot",
    last_message_at: "2026-05-07T11:00:00Z",
    preview: "Есть пионы?",
    waiting: false,
    lead_status: null,
    ...patch,
  };
}

describe("buildDome", () => {
  it("ждущего покупателя красит солнцем и считает в канале", () => {
    const dome = buildDome([row("a", { channel: "telegram", mode: "human", waiting: true })], NOW);

    expect(dome.beads[0]).toMatchObject({ tone: "waiting", sector: 2, status: "ждёт вас 1 ч" });
    expect(dome.totals.waiting).toBe(1);
    expect(dome.sectors[2]).toMatchObject({ label: "Telegram", count: 1, waiting: 1 });
  });

  it("поднимает точку по мере пути к заказу", () => {
    const { beads } = buildDome(
      [
        row("ask"),
        row("lead", { lead_status: "new" }),
        row("done", { lead_status: "done" }),
        row("cancelled", { lead_status: "cancelled" }),
      ],
      NOW,
    );
    const height = Object.fromEntries(beads.map((bead) => [bead.id, bead.height]));

    expect(height.ask).toBeLessThan(height.lead);
    expect(height.lead).toBeLessThan(height.done);
    expect(height.cancelled).toBeLessThan(height.lead);
    expect(beads.find((bead) => bead.id === "done")).toMatchObject({
      tone: "done",
      status: "заказ выполнен",
    });
    expect(beads.find((bead) => bead.id === "lead")?.status).toBe("заявка: новая");
  });

  it("не показывает диалоги старше суток, но ждущих оставляет", () => {
    const dome = buildDome(
      [
        row("old", { last_message_at: "2026-05-05T11:00:00Z" }),
        row("old-waiting", { last_message_at: "2026-05-05T11:00:00Z", waiting: true }),
        row("silent", { last_message_at: null }),
      ],
      NOW,
    );

    expect(dome.beads.map((bead) => bead.id)).toEqual(["old-waiting"]);
  });

  it("пропускает неизвестный канал и не превышает предел точек", () => {
    const rows = Array.from({ length: MAX_BEADS + 20 }, (_, index) => row(`id-${index}`));
    const dome = buildDome([row("sandbox", { channel: null }), ...rows], NOW);

    expect(dome.beads).toHaveLength(MAX_BEADS);
    expect(dome.beads.some((bead) => bead.id === "sandbox")).toBe(false);
  });

  it("диалоги канала ставит на разные жерди своей четверти", () => {
    const rows = Array.from({ length: POLES_PER_SECTOR }, (_, index) =>
      row(`id-${index}`, { channel: "instagram" }),
    );
    const poles = buildDome(rows, NOW).beads.map((bead) => bead.pole);

    expect(new Set(poles).size).toBe(POLES_PER_SECTOR);
    expect(Math.min(...poles)).toBe(POLES_PER_SECTOR);
    expect(Math.max(...poles)).toBe(POLES_PER_SECTOR * 2 - 1);
  });

  it("не двигает точки, когда список пришёл в другом порядке", () => {
    const rows = Array.from({ length: 9 }, (_, index) => row(`id-${index}`));
    const place = (list: typeof rows) =>
      Object.fromEntries(buildDome(list, NOW).beads.map((bead) => [bead.id, bead.pole]));

    expect(place([...rows].reverse())).toEqual(place(rows));
  });

  it("у менеджера без ожидания — отдельный цвет, имя берётся из телефона", () => {
    const { beads, totals } = buildDome(
      [row("m", { mode: "human", customer_name: null, customer_phone: "+7 701 000 00 00" })],
      NOW,
    );

    expect(beads[0]).toMatchObject({
      tone: "human",
      name: "+7 701 000 00 00",
      status: "ведёт менеджер",
    });
    expect(totals).toEqual({ waiting: 0, human: 1, bot: 0, done: 0 });
  });
});
