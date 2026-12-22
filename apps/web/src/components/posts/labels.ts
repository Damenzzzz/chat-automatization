export const POST_STATUS: Record<string, string> = {
  idea: "Идея",
  draft: "Черновик",
  scheduled: "Запланирован",
  publishing: "Публикуется",
  published: "Вышел",
  failed: "Не вышел",
  cancelled: "Снят",
};

export const POST_KIND: Record<string, string> = {
  new_arrival: "Привоз",
  holiday: "Праздник",
  product_of_week: "Товар недели",
  faq: "Частый вопрос",
  other: "Пост",
};

export const PLATFORMS = [
  { id: "telegram", label: "Telegram-канал" },
  { id: "instagram", label: "Instagram — напоминание вам" },
] as const;

export const PUBLISH_ERRORS: Record<string, string> = {
  telegram_failed: "Telegram не принял пост. Проверьте права бота в канале.",
  telegram_not_connected: "Telegram-канал не подключён.",
  owner_telegram_not_linked: "Не привязан ваш Telegram для напоминания.",
  reminder_failed: "Напоминание не дошло до вашего Telegram.",
  shop_suspended: "Магазин приостановлен.",
  uncertain: "Неизвестно, вышел ли пост. Проверьте канал, прежде чем публиковать снова.",
};

export function fullText(body: string, hashtags: string[]): string {
  const tags = hashtags.join(" ");
  return tags ? `${body.trim()}\n\n${tags}` : body.trim();
}

export function parseHashtags(value: string): string[] {
  return value
    .split(/[\s,]+/)
    .map((tag) => tag.replace(/^#+/, ""))
    .filter(Boolean)
    .map((tag) => `#${tag}`);
}

export function isoDay(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function startOfWeek(date: Date): Date {
  const result = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const shift = (result.getDay() + 6) % 7;
  result.setDate(result.getDate() - shift);
  return result;
}

export function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}

/** Дни сетки: неделя — 7 дней, месяц — полные недели с понедельника. */
export function gridDays(anchor: Date, mode: "week" | "month"): Date[] {
  if (mode === "week") {
    const start = startOfWeek(anchor);
    return Array.from({ length: 7 }, (_, i) => addDays(start, i));
  }
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  const last = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
  const start = startOfWeek(first);
  const end = addDays(startOfWeek(last), 6);
  const days: Date[] = [];
  for (let day = start; day <= end; day = addDays(day, 1)) days.push(day);
  return days;
}

/** Значение для input type=datetime-local в часовом поясе браузера. */
export function localInput(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${isoDay(date)}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
