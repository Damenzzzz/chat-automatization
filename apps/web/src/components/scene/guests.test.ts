import { describe, expect, it } from "vitest";

import { gather, lastMessage, MAX_GUESTS } from "./guests";

const NOW = new Date("2026-12-22T12:00:00Z").getTime();

function row(id: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    channel: "whatsapp",
    customer_name: "Айгерим",
    customer_phone: null,
    mode: "bot",
    last_message_at: "2026-12-22T11:30:00Z",
    preview: "Есть пионы?",
    waiting: false,
    lead_status: null,
    ...patch,
  } as Parameters<typeof gather>[0][number];
}

describe("gather", () => {
  it("раскладывает покупателей по состояниям и каналам", () => {
    const crowd = gather(
      [
        row("a", { waiting: true, mode: "human" }),
        row("b", { mode: "human", channel: "telegram" }),
        row("c", { lead_status: "new" }),
        row("d", { lead_status: "done" }),
      ],
      NOW,
    );
    expect(crowd.totals).toEqual({ waiting: 1, human: 1, bot: 1, done: 1 });
    expect(crowd.channels.map(({ key, count }) => [key, count])).toEqual([
      ["whatsapp", 3],
      ["telegram", 1],
    ]);
    expect(crowd.guests.map((guest) => guest.tone)).toEqual(["waiting", "human", "bot", "done"]);
  });

  it("старые диалоги не показывает, но ждущих оставляет всегда", () => {
    const old = { last_message_at: "2026-12-19T12:00:00Z" };
    const crowd = gather([row("a", old), row("b", { ...old, waiting: true })], NOW);
    expect(crowd.guests.map((guest) => guest.id)).toEqual(["b"]);
  });

  it("в демо отсчитывает сутки от последнего сообщения", () => {
    const rows = [
      row("a", { last_message_at: "2026-12-10T12:00:00Z" }),
      row("b", { last_message_at: "2026-12-10T02:00:00Z" }),
      row("c", { last_message_at: "2026-12-01T12:00:00Z" }),
    ];
    expect(gather(rows, lastMessage(rows)).guests.map((guest) => guest.id)).toEqual(["a", "b"]);
    expect(lastMessage([])).toBeUndefined();
  });

  it("считает всех, а фигурок рисует ограниченное число, ждущих — первыми", () => {
    const rows = Array.from({ length: 60 }, (_, index) => row(`c${index}`));
    const crowd = gather([...rows, row("w", { waiting: true })], NOW);
    expect(crowd.totals.bot).toBe(60);
    expect(crowd.guests).toHaveLength(MAX_GUESTS);
    expect(crowd.guests[0].id).toBe("w");
  });
});
