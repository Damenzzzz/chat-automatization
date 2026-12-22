import { describe, expect, it } from "vitest";

import { daylightAt, isDark } from "@/components/scene/daylight";

import {
  ASKS,
  contrast,
  HERO,
  HERO_PAIRS,
  INK,
  PAPER,
  phaseAt,
  SPHERES,
  STEPS,
  textTone,
  TOY_HOUR,
  toyPhase,
} from "./day";

describe("phaseAt", () => {
  const tops = [0, 900, 1800, 2700];

  it("до первой границы главный первый отрезок", () => {
    expect(phaseAt(tops, -50)).toBe(0);
    expect(phaseAt(tops, 400)).toBe(0);
  });

  it("отрезок становится главным, когда его верх поднялся выше линии чтения", () => {
    expect(phaseAt(tops, 899)).toBe(0);
    expect(phaseAt(tops, 900)).toBe(1);
    expect(phaseAt(tops, 2000)).toBe(2);
    expect(phaseAt(tops, 99_999)).toBe(3);
  });
});

describe("день лавки", () => {
  it("часы идут по порядку: утро, день, вечер, ночь, рассвет", () => {
    const hours = [HERO.hour, ...STEPS.map((step) => step.hour)];
    expect(hours).toEqual([...hours].sort((a, b) => a - b));
    expect(isDark(STEPS.find((step) => step.id === "closed")!.hour)).toBe(true);
    expect(isDark(STEPS.at(-1)!.hour)).toBe(false);
  });

  it("часы на экране совпадают с часом сцены", () => {
    for (const step of STEPS) {
      const [h, m] = step.clock.split(":").map(Number);
      const gap = Math.abs((step.hour % 24) - (h + m / 60));
      expect(Math.min(gap, 24 - gap)).toBeLessThan(0.02);
    }
  });

  it("в каждом шаге сцена показывает ровно то, о чём текст", () => {
    const byId = Object.fromEntries(STEPS.map((step) => [step.id, step]));
    const tones = (id: string) => byId[id].guests.map((guest) => guest.tone);
    expect(tones("came")).toEqual(["bot"]);
    expect(tones("human")).toContain("waiting");
    expect(tones("parcel")).toContain("done");
    expect(tones("dawn")).toEqual(["waiting"]);
    expect(byId.dawn.list).toHaveLength(3);
  });

  it("реплики висят только над теми, кто стоит в лавке, или над продавцом", () => {
    for (const phase of [HERO, ...STEPS, toyPhase(SPHERES[0])]) {
      const ids = new Set(phase.guests.map((guest) => guest.id));
      for (const bubble of phase.bubbles) {
        expect(bubble.id === "seller" || ids.has(bubble.id)).toBe(true);
      }
    }
  });

  it("первый экран задаёт только вопросы, на которые чат умеет ответить без сервера", () => {
    const asks = new Set<string>(Object.values(ASKS));
    for (const pair of HERO_PAIRS) {
      expect(asks.has(pair.ask)).toBe(true);
      expect(HERO.guests.some((guest) => guest.id === pair.guest)).toBe(true);
    }
  });
});

describe("сферы", () => {
  it("есть товары и услуги, у каждой свой вопрос", () => {
    expect(SPHERES.some((sphere) => sphere.kind === "services")).toBe(true);
    expect(new Set(SPHERES.map((sphere) => sphere.ask)).size).toBe(SPHERES.length);
  });

  it("сцена сферы — день с покупателем у прилавка", () => {
    const phase = toyPhase(SPHERES[1]);
    expect(phase.hour).toBe(TOY_HOUR);
    expect(phase.bubbles[0].text).toBe(SPHERES[1].ask);
  });
});

describe("textTone", () => {
  it("текст читается поверх неба, горизонта и земли в каждом часе страницы", () => {
    for (const hour of [HERO.hour, ...STEPS.map((step) => step.hour), TOY_HOUR]) {
      const light = daylightAt(hour);
      const color = textTone(hour) === "ink" ? INK : PAPER;
      for (const part of [light.zenith, light.horizon, light.ground]) {
        expect(contrast(color, part)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("днём тёмный текст, ночью светлый", () => {
    expect(textTone(12)).toBe("ink");
    expect(textTone(0)).toBe("paper");
  });
});
