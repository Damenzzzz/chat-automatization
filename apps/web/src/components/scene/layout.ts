export type GuestTone = "waiting" | "human" | "bot" | "done";
export type Guest = { id: string; tone: GuestTone };
/** Сдвиг сцены в долях размера холста и расстояние камеры. */
/** `turn` — поворот камеры вокруг юрты в радианах от обычного вида. */
export type Framing = { x?: number; y?: number; distance?: number; turn?: number };

export const DISPLAYS = [
  "flowers",
  "auto",
  "electronics",
  "clothes",
  "beauty",
  "food",
  "goods",
] as const;
export type Display = (typeof DISPLAYS)[number];

/** Сфера хранится названием из `GET /niches` или своими словами владельца. */
const BY_NICHE: [RegExp, Display][] = [
  [/цвет|букет|flower/, "flowers"],
  [/авто|шин|auto/, "auto"],
  [/электрон|техник|телефон|гаджет|electro/, "electronics"],
  [/одежд|обув|спорт|cloth/, "clothes"],
  [/космет|красот|салон|барбер|клиник|медиц|ювелир|украшен|аптек|beauty/, "beauty"],
  [/еда|продукт|кафе|ресторан|доставка еды|торт|пекар|food/, "food"],
];

export function displayFor(niche: string | null | undefined): Display {
  const words = (niche ?? "").toLowerCase();
  return BY_NICHE.find(([pattern]) => pattern.test(words))?.[1] ?? "goods";
}

/** Где стоят покупатели: ждущие ближе к зрителю, с ботом — у прилавка, с заказом — уходят. */
export function placeOf(tone: GuestTone, index: number): [number, number] {
  const zones: Record<GuestTone, { from: number; to: number; radius: number; row: number }> = {
    bot: { from: -0.78, to: -0.3, radius: 4.5, row: 3 },
    waiting: { from: 0.62, to: 1.2, radius: 4.7, row: 3 },
    human: { from: -1.55, to: -1.05, radius: 4.3, row: 3 },
    done: { from: 1.5, to: 2.2, radius: 5.4, row: 4 },
  };
  const { from, to, radius, row } = zones[tone];
  const line = Math.floor(index / row);
  const step = (to - from) / (row - 1);
  const angle = from + (index % row) * step + (line % 2) * step * 0.5;
  const far = radius + line * 0.95;
  return [Math.sin(angle) * far, Math.cos(angle) * far];
}
