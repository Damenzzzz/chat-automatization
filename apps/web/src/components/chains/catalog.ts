import type { Schemas } from "@/lib/api/client";
import { plural } from "@/lib/format";

export type Chain = Schemas["ChainOut"];
export type ChainKind = Chain["kind"];
export type Step = Schemas["StepOut"];
export type StepStatus = Step["status"];
export type Settings = Record<string, unknown>;

export const CHAINS_KEY = "/chains";
export const NEEDS_OWNER_KEY = "/chains/steps?status=needs_owner";
export const TEXT_MIN = 10;
export const TEXT_MAX = 700;

export type Field =
  | {
      kind: "number";
      key: string;
      label: string;
      unit: string;
      min: number;
      max: number;
      hint?: string;
    }
  | { kind: "text"; key: string; label: string; hint?: string }
  | { kind: "bool"; key: string; label: string; hint?: string }
  | { kind: "recipients"; key: string; label: string };

type Meta = {
  group: GroupKey;
  fields: Field[];
  /** Номера шагов `then`, которые ждут решения владельца; `approve` — только в режиме одобрения. */
  owner: { always?: number[]; approve?: number[] };
  /** С какого шага цепочка рвётся, если чего-то не хватает. */
  gaps?: Partial<Record<string, number>>;
};

export type GroupKey = "customers" | "booking" | "products" | "tenders" | "knowledge";

export const GROUPS: { key: GroupKey; title: string }[] = [
  { key: "customers", title: "Покупатели и заявки" },
  { key: "booking", title: "Запись" },
  { key: "products", title: "Товары" },
  { key: "tenders", title: "Закупки" },
  { key: "knowledge", title: "База знаний" },
];

const PRODUCT_HINT = "«{товар}» заменится названием товара.";

export const META: Record<ChainKind, Meta> = {
  back_in_stock: {
    group: "products",
    fields: [{ kind: "text", key: "text", label: "Текст сообщения", hint: PRODUCT_HINT }],
    owner: { approve: [1] },
  },
  new_product: {
    group: "products",
    fields: [
      {
        kind: "number",
        key: "batch",
        label: "Одна задача вместо черновиков, если товаров больше",
        unit: "шт.",
        min: 1,
        max: 50,
        hint: "Для загрузки каталога из файла: столько новинок и меньше получат по черновику.",
      },
    ],
    owner: { always: [0, 1] },
  },
  freed_slot: {
    group: "booking",
    fields: [
      {
        kind: "number",
        key: "hours_before",
        label: "Сообщать, если до начала осталось меньше",
        unit: "ч",
        min: 1,
        max: 168,
      },
      { kind: "bool", key: "post_draft", label: "Готовить черновик поста о свободном окне" },
    ],
    owner: { always: [0] },
  },
  after_visit: {
    group: "booking",
    fields: [
      {
        kind: "number",
        key: "thanks_hours",
        label: "Поблагодарить через",
        unit: "ч",
        min: 1,
        max: 72,
      },
      { kind: "text", key: "thanks_text", label: "Текст благодарности" },
      {
        kind: "number",
        key: "repeat_weeks",
        label: "Предложить записаться снова через",
        unit: "нед.",
        min: 0,
        max: 52,
        hint: "0 — не предлагать.",
      },
      { kind: "text", key: "repeat_text", label: "Текст приглашения" },
    ],
    owner: { approve: [0, 1] },
  },
  no_show: {
    group: "booking",
    fields: [
      { kind: "bool", key: "tag", label: "Ставить метку «не пришёл»" },
      { kind: "bool", key: "offer", label: "Предлагать другое время" },
      { kind: "text", key: "text", label: "Текст предложения" },
    ],
    owner: { approve: [1] },
    gaps: { no_channel: 1 },
  },
  after_purchase: {
    group: "customers",
    fields: [
      { kind: "bool", key: "tag", label: "Ставить метку по категории покупки" },
      {
        kind: "number",
        key: "review_days",
        label: "Попросить отзыв через",
        unit: "дн.",
        min: 0,
        max: 60,
        hint: "0 — не просить.",
      },
      { kind: "text", key: "review_text", label: "Текст просьбы об отзыве" },
    ],
    owner: { approve: [1] },
    gaps: { no_channel: 1 },
  },
  slow_lead: {
    group: "customers",
    fields: [
      {
        kind: "number",
        key: "minutes",
        label: "Напомнить, если заявку не взяли за",
        unit: "мин",
        min: 5,
        max: 240,
      },
      { kind: "recipients", key: "recipients", label: "Кому напоминать в Telegram" },
    ],
    owner: {},
  },
  tender_won: {
    group: "tenders",
    fields: [{ kind: "bool", key: "telegram", label: "Писать мне в Telegram" }],
    owner: { always: [0] },
  },
  question_repeat: {
    group: "knowledge",
    fields: [{ kind: "bool", key: "telegram", label: "Писать мне в Telegram" }],
    owner: { always: [0] },
  },
};

const FIX: Record<string, string> = {
  no_channel: "Подключить канал",
  booking_off: "Включить запись",
  catalog_empty: "Добавить товары",
  no_owner_telegram: "Привязать Telegram",
};

export function fixLabel(code: string): string {
  return FIX[code] ?? "Исправить";
}

export function writesToCustomer(chain: Chain): boolean {
  return "mode" in chain.defaults;
}

export function ownerSteps(chain: Chain, settings: Settings = chain.settings): Set<number> {
  const owner = META[chain.kind]?.owner ?? {};
  const approve = settings.mode === "approve" ? (owner.approve ?? []) : [];
  return new Set([...(owner.always ?? []), ...approve]);
}

/** Шаг, на котором цепочка рвётся: первый, которому не хватает канала, записи или каталога. */
export function gapOf(chain: Chain): { at: number; missing: Chain["missing"][number] } | null {
  if (chain.missing.length === 0) return null;
  const gaps = META[chain.kind]?.gaps ?? {};
  const ranked = chain.missing
    .map((missing) => ({ at: gaps[missing.code] ?? 0, missing }))
    .sort((a, b) => a.at - b.at);
  return ranked[0];
}

export function groupChains(chains: Chain[]): { key: GroupKey; title: string; items: Chain[] }[] {
  return GROUPS.map((group) => ({
    ...group,
    items: chains.filter((chain) => (META[chain.kind]?.group ?? "customers") === group.key),
  })).filter((group) => group.items.length > 0);
}

export function firedText(chain: Chain): string {
  const done = chain.stats.done_30d;
  if (done === 0) return chain.enabled ? "За 30 дней не срабатывала" : "Пока не срабатывала";
  return `За 30 дней сработала ${done} ${plural(done, "раз", "раза", "раз")}`;
}

export function needsOwnerByChain(steps: Step[] | undefined): Partial<Record<ChainKind, number>> {
  const counts: Partial<Record<ChainKind, number>> = {};
  for (const step of steps ?? []) counts[step.chain] = (counts[step.chain] ?? 0) + 1;
  return counts;
}

export function logHref(query: { chain?: string; status?: string }): string {
  const params = new URLSearchParams({ tab: "log" });
  if (query.chain) params.set("chain", query.chain);
  if (query.status) params.set("status", query.status);
  return `/services?${params.toString()}`;
}

export const STATUS_LABEL: Record<StepStatus, string> = {
  needs_owner: "Ждёт вас",
  scheduled: "Запланирован",
  done: "Сделано",
  skipped: "Не понадобился",
  dismissed: "Пропущен вручную",
  failed: "Не получилось",
};
