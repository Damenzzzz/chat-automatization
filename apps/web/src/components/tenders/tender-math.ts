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

export type TimeLeft = { value: string; unit: string; urgent: boolean; over: boolean };

/** Короткий срок для столбца списка: самая крупная единица, без остатка. */
export function timeLeft(deadline: string | null, now = Date.now()): TimeLeft | null {
  if (!deadline) return null;
  const left = new Date(deadline).getTime() - now;
  if (left <= 0) return { value: "", unit: "приём закончился", urgent: false, over: true };
  const minutes = Math.floor(left / 60_000);
  const hours = Math.floor(minutes / 60);
  const urgent = hours < 72;
  if (minutes < 60)
    return { value: String(Math.max(minutes, 1)), unit: "мин", urgent, over: false };
  if (hours < 48) return { value: String(hours), unit: "ч", urgent, over: false };
  return { value: String(Math.floor(hours / 24)), unit: "дн", urgent, over: false };
}

const DEADLINE = new Intl.DateTimeFormat("ru-RU", {
  timeZone: "Asia/Almaty",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** Дата приёма заявок по Алматы: «24 дек., 20:18». */
export function deadlineDate(value: string): string {
  return DEADLINE.format(new Date(value));
}

export type Decision = {
  price: number | null;
  profit: number | null;
  percent: number | null;
  reserve: number | null;
  fromCalc: boolean;
};

/** Цифры для «берём или нет»: из расчёта по строкам, а без него — из быстрой оценки. */
export function decision(tender: Schemas["TenderOut"]): Decision {
  const calc = tender.calc;
  const price = calc ? calc.offer_kzt : tender.our_price_kzt;
  const cost = calc ? calc.cost_kzt : tender.cost_kzt;
  const result = margin(price, cost);
  return {
    price,
    profit: calc ? calc.profit_kzt : (result?.kzt ?? null),
    percent: result?.percent ?? null,
    reserve: price === null || tender.amount_kzt === null ? null : tender.amount_kzt - price,
    fromCalc: Boolean(calc),
  };
}

/** Порядок этапов на дорожке карточки; итог — развилка из двух. */
export const TRACK: Stage[] = ["new", "watching", "preparing", "submitted"];
export const FINALS: Stage[] = ["won", "lost"];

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

export type AnalysisPoint = { text: string; quote: string | null; found: boolean };

export type Analysis = {
  summary: string;
  requirements: AnalysisPoint[];
  documents: AnalysisPoint[];
  delivery: AnalysisPoint[];
  risks: AnalysisPoint[];
  missing: string[];
  with_spec?: boolean;
  created_at?: string;
};

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

/** Пункт разбора: строка (старые разборы без цитат) или {text, quote, found}. */
function points(value: unknown): AnalysisPoint[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item): AnalysisPoint[] => {
    if (typeof item === "string") return [{ text: item, quote: null, found: false }];
    if (!item || typeof item !== "object") return [];
    const raw = item as Record<string, unknown>;
    if (typeof raw.text !== "string") return [];
    const quote = typeof raw.quote === "string" && raw.quote ? raw.quote : null;
    return [{ text: raw.text, quote, found: raw.found === true && quote !== null }];
  });
}

export function readAnalysis(value: unknown): Analysis | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  return {
    summary: typeof raw.summary === "string" ? raw.summary : "",
    requirements: points(raw.requirements),
    documents: points(raw.documents),
    delivery: points(raw.delivery),
    risks: points(raw.risks),
    missing: strings(raw.missing),
    with_spec: raw.with_spec === true,
    created_at: typeof raw.created_at === "string" ? raw.created_at : undefined,
  };
}

/** Десятичное число из поля в целое со сдвигом: «2,5» при places=3 → 2500. */
export function scaled(value: string, places: number): bigint | null {
  const text = value.replace(/\s/g, "").replace(",", ".");
  const match = /^(\d+)(?:\.(\d*))?$/.exec(text);
  if (!match) return null;
  const fraction = match[2] ?? "";
  if (fraction.length > places) return null;
  return BigInt(match[1] + fraction.padEnd(places, "0"));
}

const ZERO = BigInt(0);
const ONE = BigInt(1);
const THOUSAND = BigInt(1000);
const BASIS = BigInt(10_000);

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - ONE) / denominator;
}

export const MARGIN_MAX = 95;

export type CalcLineDraft = {
  key: string;
  productId: string | null;
  name: string;
  unit: string;
  quantity: string;
  unitCost: string;
  spec: string;
};

export type CalcDraft = {
  lines: CalcLineDraft[];
  delivery: string;
  taxes: string;
  other: string;
  margin: string;
};

export type CalcTotals = {
  lineCosts: (number | null)[];
  goods: number;
  cost: number;
  offer: number;
  profit: number;
  reserve: number | null;
  over: boolean;
};

/** Та же арифметика, что на сервере (app/tenders/calc.py): только целые, округление вверх. */
export function computeCalc(draft: CalcDraft, amount: number | null): CalcTotals | null {
  const lineCosts = draft.lines.map((line) => {
    const quantity = scaled(line.quantity, 3);
    const unitCost = parseMoney(line.unitCost);
    if (quantity === null || quantity === ZERO || unitCost === null) return null;
    return ceilDiv(quantity * BigInt(unitCost), THOUSAND);
  });
  const margin = scaled(draft.margin || "0", 2);
  if (margin === null || margin > BigInt(MARGIN_MAX * 100)) return null;
  const goods = lineCosts.reduce<bigint>((sum, value) => sum + (value ?? ZERO), ZERO);
  const extras = [draft.delivery, draft.taxes, draft.other].reduce<bigint>(
    (sum, value) => sum + BigInt(parseMoney(value) ?? 0),
    ZERO,
  );
  const cost = goods + extras;
  const offer = ceilDiv(cost * BASIS, BASIS - margin);
  const reserve = amount === null ? null : amount - Number(offer);
  return {
    lineCosts: lineCosts.map((value) => (value === null ? null : Number(value))),
    goods: Number(goods),
    cost: Number(cost),
    offer: Number(offer),
    profit: Number(offer - cost),
    reserve,
    over: reserve !== null && reserve < 0,
  };
}

export function calcDraft(calc: Schemas["CalcOut"] | null | undefined): CalcDraft {
  if (!calc) {
    return {
      lines: [emptyLine()],
      delivery: "",
      taxes: "",
      other: "",
      margin: "",
    };
  }
  return {
    lines: calc.lines.map((line, index) => ({
      key: `saved-${index}`,
      productId: line.product_id ?? null,
      name: line.name,
      unit: line.unit ?? "шт.",
      quantity: line.quantity.replace(".", ","),
      unitCost: formatMoneyInput(line.unit_cost_kzt),
      spec: line.spec ?? "",
    })),
    delivery: calc.delivery_kzt ? formatMoneyInput(calc.delivery_kzt) : "",
    taxes: calc.taxes_kzt ? formatMoneyInput(calc.taxes_kzt) : "",
    other: calc.other_kzt ? formatMoneyInput(calc.other_kzt) : "",
    margin: Number(calc.margin_percent) ? calc.margin_percent.replace(".", ",") : "",
  };
}

let lineCounter = 0;

export function emptyLine(name = "", productId: string | null = null): CalcLineDraft {
  lineCounter += 1;
  return {
    key: `new-${lineCounter}`,
    productId,
    name,
    unit: "шт.",
    quantity: "1",
    unitCost: "",
    spec: "",
  };
}

export function calcBody(draft: CalcDraft): Schemas["CalcIn"] {
  return {
    lines: draft.lines.map((line) => ({
      product_id: line.productId,
      name: line.name.trim(),
      unit: line.unit.trim() || "шт.",
      quantity: line.quantity.replace(/\s/g, "").replace(",", "."),
      unit_cost_kzt: parseMoney(line.unitCost) ?? 0,
      spec: line.spec.trim() || null,
    })),
    delivery_kzt: parseMoney(draft.delivery) ?? 0,
    taxes_kzt: parseMoney(draft.taxes) ?? 0,
    other_kzt: parseMoney(draft.other) ?? 0,
    margin_percent: (draft.margin || "0").replace(/\s/g, "").replace(",", "."),
  };
}

/** БИН и ИИН: 12 цифр, последняя — контрольная. Та же проверка, что на сервере. */
export function validBin(value: string): boolean {
  const text = value.replace(/\s/g, "");
  if (!/^\d{12}$/.test(text) || /^0+$/.test(text)) return false;
  const digits = [...text].map(Number);
  const sum = (weights: number[]) =>
    weights.reduce((total, weight, index) => total + digits[index] * weight, 0) % 11;
  let check = sum([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  if (check === 10) {
    check = sum([3, 4, 5, 6, 7, 8, 9, 10, 11, 1, 2]);
    if (check === 10) return false;
  }
  return check === digits[11];
}

export type DocumentWarning = "expired" | "before_deadline" | "soon";

export const DOCUMENT_WARNINGS: Record<DocumentWarning, string> = {
  expired: "Срок действия истёк",
  before_deadline: "Истекает до вскрытия заявок",
  soon: "Истекает в ближайший месяц",
};

export function fileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} КБ`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(".", ",")} МБ`;
}
