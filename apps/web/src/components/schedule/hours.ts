import type { Hours } from "./layout";

/** День недели в форме мастера: часы работы и необязательный перерыв. */
export type DayDraft = {
  on: boolean;
  start: string;
  end: string;
  breakStart: string;
  breakEnd: string;
};

const BLANK: DayDraft = { on: false, start: "10:00", end: "19:00", breakStart: "", breakEnd: "" };

const short = (value: string) => value.slice(0, 5);

export function toDrafts(hours: Hours[]): DayDraft[] {
  return Array.from({ length: 7 }, (_, weekday) => {
    const spans = hours
      .filter((item) => item.weekday === weekday)
      .sort((a, b) => a.start.localeCompare(b.start));
    if (!spans.length) return { ...BLANK };
    const first = spans[0];
    const last = spans[spans.length - 1];
    return {
      on: true,
      start: short(first.start),
      end: short(last.end),
      breakStart: spans.length > 1 ? short(first.end) : "",
      breakEnd: spans.length > 1 ? short(spans[1].start) : "",
    };
  });
}

/** Ошибка по дню или `null`. Перерыв — оба поля или ни одного, внутри рабочего дня. */
export function dayError(day: DayDraft): string | null {
  if (!day.on) return null;
  if (!day.start || !day.end || day.start >= day.end) return "Начало должно быть раньше конца.";
  if (!day.breakStart && !day.breakEnd) return null;
  if (!day.breakStart || !day.breakEnd) return "Укажите начало и конец перерыва.";
  if (!(day.start < day.breakStart && day.breakStart < day.breakEnd && day.breakEnd < day.end)) {
    return "Перерыв должен быть внутри рабочего дня.";
  }
  return null;
}

export function toHours(days: DayDraft[]): Hours[] {
  return days.flatMap((day, weekday) => {
    if (!day.on) return [];
    if (day.breakStart && day.breakEnd) {
      return [
        { weekday, start: day.start, end: day.breakStart },
        { weekday, start: day.breakEnd, end: day.end },
      ];
    }
    return [{ weekday, start: day.start, end: day.end }];
  });
}

/** «Пн–Пт 10:00–19:00» — краткая подпись графика в списке мастеров. */
export function hoursSummary(hours: Hours[], names: string[]): string {
  const drafts = toDrafts(hours);
  const groups: { from: number; to: number; text: string }[] = [];
  drafts.forEach((day, index) => {
    if (!day.on) return;
    const text = `${day.start}–${day.end}`;
    const last = groups[groups.length - 1];
    if (last && last.to === index - 1 && last.text === text) last.to = index;
    else groups.push({ from: index, to: index, text });
  });
  if (!groups.length) return "График не задан";
  return groups
    .map((group) => {
      const days =
        group.from === group.to ? names[group.from] : `${names[group.from]}–${names[group.to]}`;
      return `${days} ${group.text}`;
    })
    .join(", ");
}
