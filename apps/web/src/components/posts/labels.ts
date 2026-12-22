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

/** Праздники с постоянной датой — те же, что знает помощник (`apps/api/app/posts/holidays.py`). */
export const HOLIDAYS: [number, number, string][] = [
  [1, 1, "Новый год"],
  [1, 7, "Рождество"],
  [2, 14, "День влюблённых"],
  [3, 8, "Международный женский день"],
  [3, 15, "День Конституции"],
  [3, 21, "Наурыз мейрамы"],
  [5, 1, "День единства народа Казахстана"],
  [5, 7, "День защитника Отечества"],
  [5, 9, "День Победы"],
  [6, 1, "День защиты детей"],
  [7, 6, "День столицы"],
  [9, 1, "День знаний"],
  [10, 25, "День Республики"],
  [12, 16, "День Независимости"],
  [12, 31, "Канун Нового года"],
];

/** Ближайший праздник в ближайшие `within` дней, включая сегодня. */
export function nextOccasion(today: Date, within = 14): { date: Date; title: string } | null {
  for (let offset = 0; offset < within; offset += 1) {
    const day = addDays(today, offset);
    const found = HOLIDAYS.find(([m, d]) => m === day.getMonth() + 1 && d === day.getDate());
    if (found) return { date: day, title: found[2] };
  }
  return null;
}

export type Stage = "topic" | "text" | "image" | "time" | "out";

export const STAGES: { id: Stage; label: string }[] = [
  { id: "topic", label: "Идея" },
  { id: "text", label: "Текст" },
  { id: "image", label: "Картинка" },
  { id: "time", label: "Срок" },
  { id: "out", label: "Вышел" },
];

/** Сколько шагов пути «идея → текст → картинка → срок → вышел» уже пройдено. */
export function stagesDone(post: {
  body: string;
  status: string;
  scheduled_at: string | null;
  image_source?: string | null;
  image_version?: string | null;
}): Record<Stage, boolean> {
  const out = post.status === "published";
  return {
    topic: true,
    text: Boolean(post.body.trim()) || out,
    image: Boolean(post.image_source || post.image_version) || out,
    time: ["scheduled", "publishing", "published"].includes(post.status),
    out,
  };
}
