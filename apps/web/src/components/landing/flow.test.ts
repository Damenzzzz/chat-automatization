import { describe, expect, it } from "vitest";

import { STEPS } from "./day";
import { buildSpans, clockAt, createSwipe, ease, locate, neighbour, settle } from "./flow";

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
    expect(swipe(40, 0)).toBe(true);
    const tail = [36, 30, 24, 18, 12, 8, 5, 3, 2, 1].map((delta, i) => swipe(delta, 16 * (i + 1)));
    // Первые события решает ещё сам жест: в это время страница уже едет.
    expect(tail.slice(6)).not.toContain(true);
    expect(swipe(40, 900)).toBe(true);
  });
});

describe("движение", () => {
  it("начинается и заканчивается точно на разделах", () => {
    expect([ease(0), ease(1)]).toEqual([0, 1]);
    expect(ease(0.5)).toBeGreaterThan(0.5);
  });

  it("часы приходят ровно к времени шага, и через полночь тоже", () => {
    for (const step of STEPS) expect(clockAt(9, step.hour, 1)).toBe(step.clock);
    expect(clockAt(23.68, 31, 0.5)).toBe("03:20");
  });
});
