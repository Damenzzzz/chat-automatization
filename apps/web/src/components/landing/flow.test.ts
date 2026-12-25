import { describe, expect, it } from "vitest";

import { STEPS } from "./day";
import {
  buildSpans,
  carry,
  clockAt,
  createSwipe,
  ease,
  locate,
  neighbour,
  route,
  settle,
} from "./flow";

// Экран 800: обычный раздел, высокий раздел (1200) и последний.
const spans = buildSpans([0, 800, 2000], 2800, 800);

describe("отрезки прокрутки", () => {
  it("высокий раздел сначала прокручивается до конца", () => {
    expect(spans).toEqual([
      { start: 0, end: 0 },
      { start: 800, end: 1200 },
      { start: 2000, end: 2000 },
    ]);
    expect(neighbour(800, spans, 1)).toBeNull();
    expect(neighbour(1200, spans, 1)).toBe(2000);
  });

  it("назад ведёт к концу предыдущего раздела, с краёв страницы — никуда", () => {
    expect(neighbour(2000, spans, -1)).toBe(1200);
    expect(neighbour(0, spans, -1)).toBeNull();
    expect(neighbour(2000, spans, 1)).toBeNull();
  });

  it("ради короткого остатка раздела не нужен отдельный жест", () => {
    const near = buildSpans([0, 830], 1630, 800);
    expect(near[0].end).toBe(30);
    expect(neighbour(0, near, 1)).toBeNull();
    expect(neighbour(0, near, 1, 120)).toBe(830);
  });

  it("показывает, насколько сменился раздел", () => {
    expect(locate(400, spans)).toEqual({ index: 0, progress: 0.5 });
    expect(locate(1000, spans)).toEqual({ index: 1, progress: 0 });
    expect(locate(1600, spans)).toEqual({ index: 1, progress: 0.5 });
  });

  it("остановка между разделами доезжает по ходу движения", () => {
    expect(settle(400, spans, 1)).toBe(800);
    expect(settle(400, spans, -1)).toBe(0);
    expect(settle(20, spans, 1)).toBe(0);
    expect(settle(1000, spans, 1)).toBeNull();
  });
});

describe("свайп в высоком разделе", () => {
  it("останавливается на краю, пока раздел не дочитан", () => {
    expect(settle(1300, spans, 1, 900, 120)).toBe(1200);
    expect(settle(1300, spans, 1, 1150, 120)).toBe(2000);
    expect(settle(700, spans, -1, 1100, 120)).toBe(800);
    expect(settle(700, spans, -1, 850, 120)).toBe(0);
  });
});

describe("createSwipe", () => {
  it("не принимает затухание тачпада за новый жест", () => {
    const swipe = createSwipe();
    expect(swipe(40, 0)).toEqual({ fresh: true, starts: true });
    const tail = [36, 30, 24, 18, 12, 8, 5, 3, 2, 1].map((delta, i) => swipe(delta, 16 * (i + 1)));
    // Первые события решает ещё сам жест: в это время страница уже едет.
    expect(tail.slice(6).some(({ fresh }) => fresh)).toBe(false);
    expect(tail.some(({ starts }) => starts)).toBe(false);
    expect(swipe(40, 900)).toEqual({ fresh: true, starts: true });
  });

  it("замечает второй жест посреди затухания и разворот", () => {
    const swipe = createSwipe();
    [10, 40, 60, 44, 30, 18, 10, 6].forEach((delta, i) => swipe(delta, 16 * i));
    expect(swipe(24, 140).starts).toBe(true);
    expect(swipe(40, 156).starts).toBe(false);
    expect(swipe(-20, 172).starts).toBe(true);
  });
});

describe("carry", () => {
  const wide = buildSpans([0, 800, 1600], 2400, 800);
  const narrow = buildSpans([0, 600, 1900], 2500, 600);

  it("после смены размера окна оставляет на том же разделе", () => {
    expect(carry(1600, wide, narrow)).toBe(1900);
    expect(carry(800, wide, narrow)).toBe(600);
    expect(carry(1900, narrow, wide)).toBe(1600);
  });

  it("в высоком разделе держит место, а между разделами встаёт на ближайший", () => {
    expect(carry(900, narrow, narrow)).toBe(900);
    expect(carry(1300, narrow, wide)).toBe(800);
    expect(carry(1500, wide, narrow)).toBe(1900);
    expect(carry(900, wide, narrow)).toBe(1300);
  });
});

describe("движение", () => {
  it("новый жест подхватывает скорость и всё равно приезжает точно", () => {
    const path = route(500, 1600, 1.2, 1000);
    expect((path(1) - path(0)) / 1).toBeCloseTo(1.2, 1);
    expect([path(0), path(1000)]).toEqual([500, 1600]);
    expect(route(0, 800, 0, 1000)(500)).toBeCloseTo(800 * ease(0.5));
  });

  it("начинается и заканчивается точно на разделах", () => {
    expect([ease(0), ease(1)]).toEqual([0, 1]);
    expect(ease(0.5)).toBeGreaterThan(0.5);
  });

  it("часы приходят ровно к времени шага, и через полночь тоже", () => {
    for (const step of STEPS) expect(clockAt(9, step.hour, 1)).toBe(step.clock);
    expect(clockAt(23.68, 31, 0.5)).toBe("03:20");
  });
});
