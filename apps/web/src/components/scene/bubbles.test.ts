import { describe, expect, it } from "vitest";

import { settle, type Spot } from "./bubbles";

const spot = (patch: Partial<Spot>): Spot => ({
  x: 200,
  y: 300,
  w: 240,
  h: 50,
  side: "start",
  ...patch,
});

describe("settle", () => {
  it("не выпускает реплику за край сцены", () => {
    const [first] = settle([spot({ x: -20 })], 390);
    expect(first.x - 24).toBe(12);
    const [second] = settle([spot({ x: 385, side: "end" })], 390);
    expect(second.x + 24).toBe(378);
  });

  it("опускает нижнюю реплику, если они накладываются", () => {
    const [seller, guest] = settle([spot({ y: 300 }), spot({ y: 320 })], 390);
    expect(seller.y).toBe(300);
    expect(guest.y - 8 - guest.h).toBeGreaterThanOrEqual(seller.y - 8);
  });

  it("не трогает реплики, которым хватает места", () => {
    const spots = [spot({ x: 100, w: 120 }), spot({ x: 400, w: 120, y: 310 })];
    expect(settle(spots, 800)).toEqual(spots);
  });
});
