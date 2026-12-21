export type DayMode = "usual" | "closed" | "hours";
export type HolidayDay = { date: string; mode: DayMode; from: string; to: string };

const label = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", weekday: "long" });

function iso(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** 31 декабря, новогодние выходные 1–2 января и Рождество 7 января. */
export function holidayDays(year: number): HolidayDay[] {
  return [
    { date: iso(year - 1, 12, 31), mode: "usual" as const },
    { date: iso(year, 1, 1), mode: "closed" as const },
    { date: iso(year, 1, 2), mode: "closed" as const },
    { date: iso(year, 1, 7), mode: "usual" as const },
  ].map((day) => ({ ...day, from: "10:00", to: "18:00" }));
}

export function dayLabel(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return label.format(new Date(year, month - 1, day));
}

export function holidayTitle(year: number): string {
  return `График работы в новогодние праздники ${year}`;
}

export function holidayText(year: number, days: HolidayDay[], note: string): string {
  const lines = days.map((day) => {
    const mode =
      day.mode === "closed"
        ? "не работаем"
        : day.mode === "usual"
          ? "работаем по обычному графику"
          : `работаем с ${day.from} до ${day.to}`;
    return `${dayLabel(day.date)} ${day.date.slice(0, 4)}: ${mode}.`;
  });
  return [`Как магазин работает в новогодние праздники ${year}.`, ...lines, note.trim()]
    .filter(Boolean)
    .join("\n");
}

export function hoursError(day: HolidayDay): string | null {
  if (day.mode !== "hours") return null;
  if (!day.from || !day.to) return "Укажите время начала и конца.";
  return day.from < day.to ? null : "Конец дня должен быть позже начала.";
}
