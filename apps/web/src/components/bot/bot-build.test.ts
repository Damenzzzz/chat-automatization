import { describe, expect, it } from "vitest";

import type { BotState } from "@/components/shell/bot-state";

import { botParts, nextPart } from "./bot-build";

const READY: BotState = {
  status: "answering",
  balance_kzt: 10_000,
  days_left: 12,
  products: { total: 30, without_price: 0 },
  knowledge: { total: 4, unanswered: 0 },
  profile: { version: 2, saved_at: "2026-12-20T10:00:00Z" },
  check: { correct: 20, total: 20, checked_at: "2026-12-21T10:00:00Z", outdated: false },
  channels: { working: 2, paused: 0, broken: 0, pending: 0 },
  chains: { enabled: 3, total: 8 },
};

const next = (patch: Partial<BotState>) => nextPart(botParts({ ...READY, ...patch }))?.step?.label;

describe("botParts", () => {
  it("у собранного бота все части готовы и следующего дела нет", () => {
    const parts = botParts(READY);
    expect(parts.map((part) => part.state)).toEqual(Array(5).fill("ready"));
    expect(parts[0].text).toBe("30 позиций, 4 статьи в базе знаний");
    expect(nextPart(parts)).toBeNull();
  });

  it("сначала то, без чего бот не работает, потом улучшения", () => {
    expect(
      next({
        status: "no_channel",
        knowledge: { total: 4, unanswered: 3 },
        channels: { working: 0, paused: 0, broken: 0, pending: 0 },
      }),
    ).toBe("Подключить канал");
    expect(next({ knowledge: { total: 4, unanswered: 3 }, check: null })).toBe(
      "Ответить на вопросы",
    );
    expect(next({ products: { total: 0, without_price: 0 }, profile: null })).toBe(
      "Добавить товары",
    );
  });

  it("проверка до правок характера просит повторить её", () => {
    const check = { ...READY.check!, outdated: true };
    expect(next({ check })).toBe("Проверить заново");
    expect(next({ check: { ...READY.check!, correct: 17 } })).toBe("Разобрать ошибки");
    expect(next({ check: null })).toBe("Проверить бота");
  });

  it("пустой баланс важнее состояния каналов", () => {
    expect(
      next({
        status: "no_balance",
        balance_kzt: 0,
        channels: { working: 1, paused: 0, broken: 1, pending: 0 },
      }),
    ).toBe("Пополнить баланс");
  });

  it("канал без связи при работающих остальных только просит внимания", () => {
    const parts = botParts({
      ...READY,
      channels: { working: 1, paused: 0, broken: 1, pending: 0 },
    });
    expect(parts[3].state).toBe("attention");
  });

  it("пауза бота и пауза всех каналов объясняются по-разному", () => {
    expect(next({ status: "paused" })).toBe("Перейти к диалогам");
    expect(
      next({ status: "no_channel", channels: { working: 0, paused: 2, broken: 0, pending: 0 } }),
    ).toBe("Открыть каналы");
  });
});
