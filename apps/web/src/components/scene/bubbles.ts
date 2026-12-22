/** Точка над головой, размер реплики и сторона, в которую она раскрыта. */
export type Spot = { x: number; y: number; w: number; h: number; side: "start" | "end" };

const EDGE = 12;
const TAIL = 24;
const GAP = 6;
const LIFT = 8;

function left(spot: Spot): number {
  return spot.side === "start" ? spot.x - TAIL : spot.x + TAIL - spot.w;
}

/** Реплики не выходят за края сцены и не ложатся друг на друга: нижняя опускается. */
export function settle(spots: Spot[], width: number): Spot[] {
  const inside = spots.map((spot) => {
    const from = left(spot);
    const to = Math.max(EDGE, Math.min(from, width - EDGE - spot.w));
    return { ...spot, x: spot.x + to - from };
  });
  const order = [...inside].sort((a, b) => a.y - b.y);
  for (let i = 1; i < order.length; i += 1) {
    for (let k = 0; k < i; k += 1) {
      const [upper, lower] = [order[k], order[i]];
      const beside =
        left(upper) + upper.w + GAP <= left(lower) || left(lower) + lower.w + GAP <= left(upper);
      const need = upper.y - LIFT + GAP + lower.h + LIFT;
      if (!beside && lower.y < need) lower.y = need;
    }
  }
  return inside;
}
