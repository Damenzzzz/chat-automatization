import { describe, expect, it } from "vitest";

import { createQuality, follow, moving, type Spring } from "./motion";

function run(fps: number, seconds: number): Spring {
  const spring = { value: 0, speed: 0 };
  for (let i = 0; i < fps * seconds; i += 1) follow(spring, 1, 0.3, 1 / fps);
  return spring;
}

describe("follow", () => {
  it("едет одинаково при 30 и 120 кадрах в секунду", () => {
    expect(run(30, 0.2).value).toBeCloseTo(run(120, 0.2).value, 5);
  });

  it("доезжает до цели без перелёта", () => {
    const spring = { value: 0, speed: 0 };
    for (let i = 0; i < 180; i += 1) {
      follow(spring, 1, 0.3, 1 / 60);
      expect(spring.value).toBeLessThanOrEqual(1);
    }
    expect(moving(spring, 1)).toBe(false);
  });

  it("трогается плавно: первый кадр короче следующего", () => {
    const spring = { value: 0, speed: 0 };
    follow(spring, 1, 0.3, 1 / 60);
    const first = spring.value;
    follow(spring, 1, 0.3, 1 / 60);
    expect(spring.value - first).toBeGreaterThan(first);
  });
});

describe("createQuality", () => {
  it("снижает плотность, только если кадры долго не успевают", () => {
    const quality = createQuality(1.75);
    for (let i = 0; i < 200; i += 1) quality.note(16.7);
    quality.note(120);
    expect(quality.ratio).toBe(1.75);
    for (let i = 0; i < 25; i += 1) quality.note(30);
    expect(quality.ratio).toBeCloseTo(1.4);
    for (let i = 0; i < 200; i += 1) quality.note(30);
    expect(quality.ratio).toBe(1);
  });

  it("не считает паузу скрытой вкладки медленным кадром", () => {
    const quality = createQuality(1.75);
    for (let i = 0; i < 50; i += 1) quality.note(900);
    expect(quality.ratio).toBe(1.75);
  });
});
