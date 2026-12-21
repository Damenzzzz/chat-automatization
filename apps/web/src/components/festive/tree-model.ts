export type Slot = { x: number; y: number };

/** Ярусы ёлки в процентах от блока: высота и половина ширины на этой высоте. */
const ROWS = [
  { y: 23, half: 0, count: 1 },
  { y: 34, half: 7, count: 2 },
  { y: 45, half: 9, count: 2 },
  { y: 55, half: 18, count: 3 },
  { y: 67, half: 16, count: 3 },
  { y: 78, half: 29, count: 5 },
];

const ALL: Slot[] = ROWS.flatMap(({ y, half, count }) =>
  Array.from({ length: count }, (_, index) => {
    const part = count === 1 ? 0 : (index / (count - 1)) * 2 - 1;
    return { x: 50 + part * half, y: y + Math.abs(part) * 2 };
  }),
);

/** Каждая следующая игрушка — на самое пустое место, чтобы ёлка была ровной при любом числе. */
function spread(slots: Slot[]): Slot[] {
  const rest = [...slots];
  const result = rest.splice(6, 1);
  while (rest.length) {
    const room = rest.map((slot) =>
      Math.min(...result.map((used) => Math.hypot(used.x - slot.x, used.y - slot.y))),
    );
    result.push(...rest.splice(room.indexOf(Math.max(...room)), 1));
  }
  return result;
}

export const SLOTS: Slot[] = spread(ALL);

export function toySize(total: number | null, max: number): number {
  if (!total || max <= 0) return 18;
  return Math.round(18 + 12 * Math.sqrt(Math.min(1, total / max)));
}
