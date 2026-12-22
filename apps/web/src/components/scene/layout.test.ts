import { describe, expect, it } from "vitest";

import { displayFor, placeOf, type GuestTone } from "./layout";

describe("displayFor", () => {
  it("кладёт на прилавок товар своей сферы, а незнакомой — обычные покупки", () => {
    expect(displayFor("Цветы и подарки")).toBe("flowers");
    expect(displayFor("Автосервис и шиномонтаж")).toBe("auto");
    expect(displayFor("Оптовая торговля")).toBe("goods");
    expect(displayFor(null)).toBe("goods");
  });
});

describe("placeOf", () => {
  const tones: GuestTone[] = ["waiting", "human", "bot", "done"];

  it("никого не ставит друг на друга и в юрту", () => {
    const spots = tones.flatMap((tone) =>
      Array.from({ length: 7 }, (_, index) => placeOf(tone, index)),
    );
    for (const [x, z] of spots) expect(Math.hypot(x, z)).toBeGreaterThan(3.6);
    for (let a = 0; a < spots.length; a += 1) {
      for (let b = a + 1; b < spots.length; b += 1) {
        expect(Math.hypot(spots[a][0] - spots[b][0], spots[a][1] - spots[b][1])).toBeGreaterThan(
          0.55,
        );
      }
    }
  });
});
