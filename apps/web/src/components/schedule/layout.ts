import type { Schemas } from "@/lib/api/client";

export type Appointment = Schemas["AppointmentOut"];
export type Staff = Schemas["StaffOut"];
export type Hours = Schemas["HoursIn"];
export type DayOff = Schemas["ExceptionOut"];
export type Status = Appointment["status"];

export const WEEKDAYS = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
export const WEEKDAY_NAMES = [
  "Понедельник",
  "Вторник",
  "Среда",
  "Четверг",
  "Пятница",
  "Суббота",
  "Воскресенье",
];

export const STATUS_LABELS: Record<Status, string> = {
  pending: "Ждёт подтверждения",
  booked: "Записан",
  done: "Пришёл",
  no_show: "Не пришёл",
  cancelled: "Отменена",
};

export const ACTIVE: Status[] = ["pending", "booked"];
const DEFAULT_FROM = 9 * 60;
const DEFAULT_TO = 20 * 60;

/** «15:00» или «15:00:00» → минуты от полуночи. */
export function toMinutes(value: string): number {
  const [hours = "0", minutes = "0"] = value.split(":");
  return Number(hours) * 60 + Number(minutes);
}

export function clock(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return `${String(hours).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

function parseDay(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date));
}

export function addDays(day: string, days: number): string {
  const moment = parseDay(day);
  moment.setUTCDate(moment.getUTCDate() + days);
  return moment.toISOString().slice(0, 10);
}

/** 0 — понедельник, как `weekday` в API. */
export function weekday(day: string): number {
  return (parseDay(day).getUTCDay() + 6) % 7;
}

export function weekOf(day: string): string[] {
  const monday = addDays(day, -weekday(day));
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

export function dayTitle(day: string): string {
  const [, month, date] = day.split("-");
  return `${WEEKDAYS[weekday(day)]}, ${date}.${month}`;
}

/** Рабочие отрезки мастера в этот день: исключение важнее недельного графика. */
export function workHours(staff: Staff, day: string): [number, number][] {
  const covering = staff.exceptions.filter((off) => off.day_from <= day && day <= off.day_to);
  if (covering.some((off) => !off.start || !off.end)) return [];
  const special = covering.map((off) => [toMinutes(off.start!), toMinutes(off.end!)]);
  const regular = staff.hours
    .filter((item) => item.weekday === weekday(day))
    .map((item) => [toMinutes(item.start), toMinutes(item.end)]);
  return (special.length ? special : regular)
    .map(([start, end]) => [start, end] as [number, number])
    .sort((a, b) => a[0] - b[0]);
}

/** Границы сетки дня по целым часам: рабочие часы мастеров и записи вне их. */
export function dayRange(staff: Staff[], appointments: Appointment[], day: string) {
  const spans = [
    ...staff.flatMap((person) => workHours(person, day)),
    ...appointments
      .filter((item) => item.day === day)
      .map((item) => [toMinutes(item.start), endMinutes(item)] as [number, number]),
  ];
  if (!spans.length) return { from: DEFAULT_FROM, to: DEFAULT_TO };
  const from = Math.min(...spans.map(([start]) => start));
  const to = Math.max(...spans.map(([, end]) => end));
  return { from: Math.floor(from / 60) * 60, to: Math.min(24 * 60, Math.ceil(to / 60) * 60) };
}

/** Конец в минутах; запись через полночь обрезается концом дня. */
export function endMinutes(item: Appointment): number {
  const end = toMinutes(item.end);
  return end <= toMinutes(item.start) ? 24 * 60 : end;
}

export type Placed = {
  item: Appointment;
  top: number;
  height: number;
  lane: number;
  lanes: number;
};

export function overlaps(a: Appointment, b: Appointment): boolean {
  return toMinutes(a.start) < endMinutes(b) && toMinutes(b.start) < endMinutes(a);
}

/**
 * Положение записей в колонке мастера (доли высоты сетки). Пересекаются только отменённые
 * с активными или записи вне сетки — их ставим рядом, в соседние дорожки.
 */
export function placeInColumn(items: Appointment[], range: { from: number; to: number }): Placed[] {
  const span = range.to - range.from;
  const sorted = [...items].sort(
    (a, b) => toMinutes(a.start) - toMinutes(b.start) || endMinutes(b) - endMinutes(a),
  );
  const placed: Placed[] = [];
  let group: Placed[] = [];
  let groupEnd = -1;
  const close = () => {
    const lanes = Math.max(1, ...group.map((p) => p.lane + 1));
    group.forEach((p) => (p.lanes = lanes));
    group = [];
  };
  for (const item of sorted) {
    const start = toMinutes(item.start);
    if (start >= groupEnd) close();
    const taken = new Set(group.filter((p) => endMinutes(p.item) > start).map((p) => p.lane));
    let lane = 0;
    while (taken.has(lane)) lane += 1;
    const top = Math.max(0, (start - range.from) / span);
    const bottom = Math.min(1, (endMinutes(item) - range.from) / span);
    const entry = { item, top, height: Math.max(bottom - top, 0), lane, lanes: 1 };
    group.push(entry);
    placed.push(entry);
    groupEnd = Math.max(groupEnd, endMinutes(item));
  }
  close();
  return placed;
}

/** Свободные часы для кнопок «записать» в колонке мастера. */
export function openHours(
  person: Staff,
  appointments: Appointment[],
  day: string,
  range: { from: number; to: number },
): number[] {
  const work = workHours(person, day);
  const busy = appointments.filter(
    (item) => item.staff_id === person.id && item.day === day && ACTIVE.includes(item.status),
  );
  const result: number[] = [];
  for (let hour = range.from; hour < range.to; hour += 60) {
    const inside = work.some(([start, end]) => start <= hour && hour < end);
    const taken = busy.some((item) => toMinutes(item.start) < hour + 60 && hour < endMinutes(item));
    if (inside && !taken) result.push(hour);
  }
  return result;
}

const MONTHS = [
  "января",
  "февраля",
  "марта",
  "апреля",
  "мая",
  "июня",
  "июля",
  "августа",
  "сентября",
  "октября",
  "ноября",
  "декабря",
];

/** «Среда, 23 декабря». */
export function longDayTitle(day: string): string {
  const [, month, date] = day.split("-").map(Number);
  return `${WEEKDAY_NAMES[weekday(day)]}, ${date} ${MONTHS[month - 1]}`;
}

/** Длительность словами: «2 ч 30 мин», «45 мин». */
export function spanText(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} мин`;
  return rest ? `${hours} ч ${rest} мин` : `${hours} ч`;
}

export function plural(count: number, forms: [string, string, string]): string {
  const tens = count % 100;
  const ones = count % 10;
  if (tens >= 11 && tens <= 14) return forms[2];
  if (ones === 1) return forms[0];
  if (ones >= 2 && ones <= 4) return forms[1];
  return forms[2];
}

export type Segment =
  | { kind: "free"; from: number; to: number; staffId: string }
  | { kind: "visit"; item: Appointment };

/** Свободные отрезки мастера: рабочие часы минус активные записи. */
export function freeSpans(
  person: Staff,
  appointments: Appointment[],
  day: string,
): [number, number][] {
  const busy = appointments
    .filter(
      (item) => item.staff_id === person.id && item.day === day && ACTIVE.includes(item.status),
    )
    .map((item) => [toMinutes(item.start), endMinutes(item)] as [number, number])
    .sort((a, b) => a[0] - b[0]);
  const result: [number, number][] = [];
  for (const [start, end] of workHours(person, day)) {
    let cursor = start;
    for (const [from, to] of busy) {
      if (to <= cursor || from >= end) continue;
      if (from > cursor) result.push([cursor, from]);
      cursor = Math.max(cursor, to);
    }
    if (cursor < end) result.push([cursor, end]);
  }
  return result;
}

/** Лента дня одного мастера для телефона: визиты и свободные окна по порядку. */
export function dayTimeline(person: Staff, appointments: Appointment[], day: string): Segment[] {
  const visits: Segment[] = appointments
    .filter((item) => item.staff_id === person.id && item.day === day)
    .map((item) => ({ kind: "visit", item }));
  const free: Segment[] = freeSpans(person, appointments, day).map(([from, to]) => ({
    kind: "free",
    from,
    to,
    staffId: person.id,
  }));
  const at = (segment: Segment) =>
    segment.kind === "visit" ? toMinutes(segment.item.start) : segment.from;
  return [...visits, ...free].sort((a, b) => at(a) - at(b));
}

export type DaySummary = { visits: number; pending: Appointment[]; freeMinutes: number };

/** Сводка дня: активные визиты, ждущие подтверждения и свободное время всех мастеров. */
export function daySummary(staff: Staff[], appointments: Appointment[], day: string): DaySummary {
  const own = appointments.filter((item) => item.day === day);
  return {
    visits: own.filter((item) => ACTIVE.includes(item.status)).length,
    pending: own
      .filter((item) => item.status === "pending")
      .sort((a, b) => a.start.localeCompare(b.start)),
    freeMinutes: staff
      .filter((person) => person.is_active)
      .flatMap((person) => freeSpans(person, appointments, day))
      .reduce((sum, [from, to]) => sum + to - from, 0),
  };
}

/** Цвет визита по статусу: ждёт человека — солнце, записан — небо. */
export const STATUS_TONE: Record<Status, string> = {
  booked: "bg-sky-soft text-ink",
  pending: "bg-sun-soft text-ink",
  done: "bg-mist text-steel",
  no_show: "bg-alert-soft text-alert",
  cancelled: "bg-mist text-steel line-through",
};
