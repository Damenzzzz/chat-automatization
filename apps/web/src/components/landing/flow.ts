/** Отрезок прокрутки, на котором раздел стоит на экране. У раздела ростом с экран начало и конец совпадают. */
export type Span = { start: number; end: number };

/** `progress`: 0 — раздел стоит, 1 — следующий полностью его сменил. */
export type Place = { index: number; progress: number };

const PAUSE = 200;
const HITCH = 500;
const MEMORY = 60;
const RECENT = 6;
const COMMIT = 0.06;
const NOTICE = 4;
const PUSH = 14;

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function buildSpans(starts: number[], total: number, view: number): Span[] {
  // Браузер встаёт только на целые пиксели: до дробной границы он бы не доехал.
  const whole = starts.map(Math.floor);
  return whole.map((start, i) => ({
    start,
    end: Math.max(start, (whole[i + 1] ?? total) - view),
  }));
}

export function locate(y: number, spans: Span[]): Place {
  for (let i = spans.length - 1; i >= 0; i -= 1) {
    const { start, end } = spans[i];
    if (y < start && i > 0) continue;
    const next = spans[i + 1];
    if (!next || y <= end) return { index: i, progress: 0 };
    return { index: i, progress: clamp((y - end) / Math.max(1, next.start - end), 0, 1) };
  }
  return { index: 0, progress: 0 };
}

/**
 * Куда доехать, если прокрутка остановилась между разделами. `null` — стоим на месте. `from` — где
 * начался свайп: если высокий раздел ещё не дочитан, свайп останавливается на его краю.
 */
export function settle(
  y: number,
  spans: Span[],
  direction: number,
  from: number | null = null,
  slack = 1,
): number | null {
  const { index, progress } = locate(y, spans);
  if (progress <= 0 || progress >= 1) return null;
  if (from !== null) {
    const { end } = spans[index];
    const { start } = spans[index + 1];
    const origin = locate(from, spans).index;
    if (direction > 0 && origin === index && from < end - slack) return end;
    if (direction < 0 && origin === index + 1 && from > start + slack) return start;
  }
  const forward = direction > 0 ? progress > COMMIT : progress > 1 - COMMIT;
  return forward ? spans[index + 1].start : spans[index].end;
}

/**
 * Соседняя остановка для колеса и клавиш, если раздел уже прокручен до края. `slack` — остаток
 * раздела, ради которого не стоит отдельного жеста: он проедет вместе с переходом.
 */
export function neighbour(y: number, spans: Span[], direction: number, slack = 1): number | null {
  const { index, progress } = locate(y, spans);
  if (progress > 0) return direction > 0 ? spans[index + 1].start : spans[index].end;
  const { start, end } = spans[index];
  if (direction > 0) return y >= end - slack ? (spans[index + 1]?.start ?? null) : null;
  return y <= start + slack ? (spans[index - 1]?.end ?? null) : null;
}

function average(list: number[]): number {
  return list.reduce((sum, value) => sum + value, 0) / Math.max(1, list.length);
}

/**
 * Отличает новый жест от инерции тачпада: у инерции скорость только падает. `fresh` — это ещё сам
 * жест, а не его затухание; `starts` — жест только что начался: после паузы, в другую сторону или
 * резким разгоном посреди затухания.
 */
export function createSwipe() {
  let history: number[] = [];
  let last = -Infinity;
  let sign = 0;
  let peak = 0;
  let low = 0;
  return (delta: number, time: number): { fresh: boolean; starts: boolean } => {
    const size = Math.abs(delta);
    const gap = time - last;
    // Страница подвисла посреди инерции: событие пришло поздно, но скорость всё ещё падает.
    const hitch = gap < HITCH && size < (history.at(-1) ?? 0);
    const turned = size >= NOTICE && sign !== 0 && Math.sign(delta) !== sign;
    const pushed = size >= PUSH && low < peak * 0.6 && size > low * 2;
    const starts = (gap > PAUSE && !hitch) || turned || pushed;
    if (starts) {
      history = [];
      peak = size;
      low = size;
    }
    if (size >= NOTICE || !sign) sign = Math.sign(delta);
    if (size > peak) peak = low = size;
    low = Math.min(low, size);
    last = time;
    history.push(size);
    if (history.length > MEMORY) history.shift();
    return { fresh: average(history.slice(-RECENT)) >= average(history), starts };
  };
}

/** То же место страницы после того, как разделы сменили высоту: поворот экрана, размер окна. */
export function carry(y: number, before: Span[], after: Span[]): number {
  const { index, progress } = locate(y, before);
  const was = before[index];
  const now = after[index];
  if (progress > 0) return progress > 0.5 ? after[index + 1].start : now.end;
  if (was.end > was.start && y >= was.end - 1) return now.end;
  return clamp(now.start + (y - was.start), now.start, now.end);
}

/**
 * Путь между остановками. С места — `ease`; если страница уже едет, скорость (px/мс) продолжается
 * без рывка, поэтому новый жест можно принять посреди перехода.
 */
export function route(from: number, to: number, speed: number, time: number) {
  return (elapsed: number): number => {
    const t = clamp(elapsed / time, 0, 1);
    if (Math.abs(speed) < 0.05) return from + (to - from) * ease(t);
    const rest = (1 - t) ** 2;
    return (1 + 2 * t) * rest * from + t * rest * time * speed + (1 - (1 + 2 * t) * rest) * to;
  };
}

/** Быстро трогается и долго, мягко садится. */
export function ease(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const a = t ** 2;
  const b = (1 - t) ** 2.9;
  return a / (a + b);
}

/** Часы проматываются от одного часа дня к другому, пока сменяется раздел. */
export function clockAt(from: number, to: number, progress: number): string {
  const minutes = Math.round((from + (to - from) * clamp(progress, 0, 1)) * 60) % 1440;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}
