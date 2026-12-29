import { describe, expect, it } from "vitest";

import type { Schemas } from "@/lib/api/client";

import { channelStates, stateOf } from "./channel-state";

function channel(patch: Partial<Schemas["ChannelOut"]>): Schemas["ChannelOut"] {
  return {
    id: "c",
    type: "telegram",
    name: null,
    status: "active",
    paused: false,
    last_error: null,
    ...patch,
  };
}

describe("channel-state", () => {
  it("ставит сломанные каналы первыми, неподключённые и Instagram — в конец", () => {
    const states = channelStates([
      channel({ id: "t", type: "telegram" }),
      channel({ id: "w", type: "whatsapp", status: "error", last_error: "Токен устарел" }),
    ]);
    expect(states.map((state) => [state.kind, state.tone])).toEqual([
      ["whatsapp", "error"],
      ["telegram", "ok"],
      ["web", "off"],
      ["instagram", "soon"],
    ]);
    expect(states[0].action).toBe("Исправить");
    expect(states[2].action).toBe("Подключить");
  });

  it("у сайтов показывает худшее состояние и число работающих", () => {
    const ok = [channel({ id: "a", type: "web" }), channel({ id: "b", type: "web" })];
    expect(stateOf("web", ok).hint).toBe("Бот отвечает на 2 сайтах.");
    expect(stateOf("web", [...ok, channel({ id: "c", type: "web", paused: true })]).tone).toBe(
      "paused",
    );
  });

  it("для WhatsApp берёт последний канал, как и раздел ниже", () => {
    const states = channelStates([
      channel({ id: "old", type: "whatsapp", status: "error" }),
      channel({ id: "new", type: "whatsapp", status: "pending" }),
    ]);
    expect(states.find((state) => state.kind === "whatsapp")?.tone).toBe("waiting");
  });

  it("не обещает ответ бота, когда магазин на паузе или без денег", () => {
    const own = [channel({ type: "telegram" })];
    expect(stateOf("telegram", own, "answering").hint).toBe("Бот отвечает покупателям.");
    expect(stateOf("telegram", own, "paused").hint).toMatch(/на паузе/);
    expect(stateOf("telegram", own, "no_balance").hint).toMatch(/баланс закончился/);
  });
});
