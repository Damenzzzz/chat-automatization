import type { Schemas } from "@/lib/api/client";

export type Stage = keyof typeof STAGES;
export type ChecklistItem = Schemas["TenderChecklistItem"];

export const STAGES = {
  new: "Новые",
  watching: "Слежу",
  preparing: "Готовлю заявку",
  submitted: "Заявка подана",
  won: "Выиграли",
  lost: "Не выиграли",
  skipped: "Не участвуем",
} as const;

export const STAGE_KEYS = Object.keys(STAGES) as (keyof typeof STAGES)[];

export const PORTALS: Record<string, string> = {
  goszakup: "goszakup.gov.kz",
  samruk: "Самрук-Қазына",
  mitwork: "mitwork",
  other: "Другая площадка",
};

export function isStage(value: string | null): value is keyof typeof STAGES {
  return value !== null && value in STAGES;
}

export type Margin = { kzt: number; percent: number | null };

/** Маржа считается от нашей цены: сколько из неё остаётся после себестоимости. */
export function margin(price: number | null, cost: number | null): Margin | null {
  if (price === null || cost === null) return null;
  const kzt = price - cost;
  return { kzt, percent: price > 0 ? Math.round((kzt / price) * 1000) / 10 : null };
}

export function overBudget(price: number | null, amount: number | null): number | null {
  if (price === null || amount === null || price <= amount) return null;
  return price - amount;
}

export type Countdown = { text: string; urgent: boolean; over: boolean };

export function countdown(deadline: string | null, now = Date.now()): Countdown | null {
  if (!deadline) return null;
  const left = new Date(deadline).getTime() - now;
  if (left <= 0) return { text: "Приём заявок закончился", urgent: false, over: true };
  const minutes = Math.floor(left / 60_000);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const urgent = hours < 72;
  if (minutes < 60) return { text: `Осталось ${Math.max(minutes, 1)} мин`, urgent, over: false };
  if (hours < 24) return { text: `Осталось ${hours} ч ${minutes % 60} мин`, urgent, over: false };
  return { text: `Осталось ${days} дн ${hours % 24} ч`, urgent, over: false };
}

/** Документы из разбора дописываются в чек-лист без повторов. */
export function withDocuments(list: ChecklistItem[], documents: string[]): ChecklistItem[] {
  const known = new Set(list.map((item) => item.text.trim().toLowerCase()));
  const added: ChecklistItem[] = [];
  for (const raw of documents) {
    const text = raw.trim().slice(0, 300);
    if (!text || known.has(text.toLowerCase())) continue;
    known.add(text.toLowerCase());
    added.push({ text, done: false });
  }
  return [...list, ...added].slice(0, 50);
}

/** Слова для поиска пишут через запятую или с новой строки. */
export function splitWords(value: string): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const part of value.split(/[,\n;]/)) {
    const word = part.replace(/\s+/g, " ").trim();
    if (word && !seen.has(word.toLowerCase())) {
      seen.add(word.toLowerCase());
      words.push(word);
    }
  }
  return words;
}

export function parseMoney(value: string): number | null {
  const digits = value.replace(/\D/g, "");
  return digits ? Number(digits) : null;
}

export function formatMoneyInput(value: number | null): string {
  return value === null ? "" : new Intl.NumberFormat("ru-RU").format(value);
}

export type Analysis = {
  summary: string;
  requirements: string[];
  documents: string[];
  delivery: string[];
  risks: string[];
  missing: string[];
  with_spec?: boolean;
  created_at?: string;
};

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

export function readAnalysis(value: unknown): Analysis | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  return {
    summary: typeof raw.summary === "string" ? raw.summary : "",
    requirements: strings(raw.requirements),
    documents: strings(raw.documents),
    delivery: strings(raw.delivery),
    risks: strings(raw.risks),
    missing: strings(raw.missing),
    with_spec: raw.with_spec === true,
    created_at: typeof raw.created_at === "string" ? raw.created_at : undefined,
  };
}
