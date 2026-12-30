import { count, money } from "@/lib/format";

export type TraceStep = Record<string, unknown> & { node?: string };

export type TraceTone = "normal" | "muted" | "warn" | "error";

export type TraceLine = {
  text: string;
  tone: TraceTone;
};

export type TraceReason = {
  tone: "info" | "warn" | "error";
  text: string;
};

export type TraceSummary = {
  isEmpty: boolean;
  status: "error" | "unanswered" | "shortcut" | "normal";
  statusLabel: string | null;
  noModel: boolean;
  chargeKzt: number | null;
  priceKzt: number | null;
  reasons: TraceReason[];
  lines: TraceLine[];
};

export type TraceInput = {
  steps: TraceStep[];
  model?: string | null;
  latencyMs?: number | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
  cachedTokens?: number | null;
  modelCalls?: number | null;
  delivered?: boolean | null;
};

const INTENTS: Record<string, string> = {
  product: "вопрос о товаре",
  policy: "вопрос о доставке, оплате или условиях",
  order: "хочет заказать",
  human: "просит менеджера",
  smalltalk: "приветствие или разговор",
  offtopic: "вопрос не про магазин",
};

const LANGS: Record<string, string> = {
  ru: "русский",
  kk: "казахский",
  mixed: "смесь русского и казахского",
};

const UNDERSTAND_SOURCES: Record<string, string> = {
  shortcut: "разобрано правилом, без модели",
  heuristic: "разобрано по ключевым словам, без модели",
  guard: "определено фильтром, без модели",
  llm: "разобрано моделью",
  photo: "взято с фото",
};

const SHOTS: Record<string, string> = {
  product: "товар",
  receipt: "чек об оплате",
  other: "не товар",
};

const TOOLS: Record<string, string> = {
  search_products: "поискал товары",
  get_product: "открыл карточку товара",
  search_kb: "поискал в базе знаний",
  create_lead: "создал заявку",
  handoff: "передал диалог менеджеру",
};

const SLOT_LABELS: Record<string, string> = {
  occasion: "повод",
  car_make: "марка",
  car_model: "модель",
  year: "год",
  brand: "бренд",
  size: "размер",
  color: "цвет",
  recipient: "для кого",
  sku: "артикул",
  delivery_time: "доставка",
};

const THINKING_LABELS: Record<string, string> = {
  minimal: "минимальные",
  low: "низкие",
  medium: "средние",
  high: "высокие",
};

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string | number => typeof item === "string" || typeof item === "number")
    .map(String)
    .filter(Boolean);
}

function numberList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is number => typeof item === "number" && Number.isFinite(item));
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function formatSlots(raw: unknown): string | null {
  const slots = asRecord(raw);
  if (!slots) return null;
  const parts: string[] = [];
  const budget = asNumber(slots.budget_max);
  if (budget !== null) parts.push(`бюджет до ${money(budget)}`);
  for (const [key, label] of Object.entries(SLOT_LABELS)) {
    const value = slots[key];
    if (typeof value === "string" && value.trim()) {
      parts.push(`${label}: ${value.trim()}`);
    } else if (typeof value === "number" && Number.isFinite(value)) {
      parts.push(`${label}: ${value}`);
    }
  }
  return parts.length ? parts.join(", ") : null;
}

function hasWeakFlag(step: TraceStep): boolean {
  return step.weak === true || (Array.isArray(step.weak) && step.weak.length > 0);
}

export function describeStep(step: TraceStep, { sandbox = false } = {}): TraceLine | null {
  const node = typeof step.node === "string" ? step.node : "";
  switch (node) {
    case "ingest": {
      if (step.shop_paused === true) {
        return { text: "Бот поставлен на паузу в настройках магазина.", tone: "warn" };
      }
      if (step.mode === "human") {
        return { text: "Диалог уже вёл менеджер.", tone: "muted" };
      }
      return null;
    }
    case "transcribe": {
      if (step.failed === true) {
        return { text: "Не удалось распознать голосовое сообщение.", tone: "error" };
      }
      const base =
        step.hinted === true
          ? "Голос распознан с подсказками каталога"
          : "Голос распознан без подсказок каталога";
      const recognized = asNumber(step.recognized);
      const total = asNumber(step.total);
      const counts =
        recognized !== null && total !== null && total > 1 ? ` (${recognized} из ${total})` : "";
      const langs = Array.from(
        new Set(stringList(step.languages).map((code) => LANGS[code] ?? code)),
      );
      const langNote = langs.length ? ` — ${langs.join(", ")}` : "";
      return { text: `${base}${counts}${langNote}.`, tone: "normal" };
    }
    case "receive_photos": {
      const total = asNumber(step.total) ?? 0;
      const saved = asNumber(step.saved) ?? 0;
      if (saved < total) {
        return { text: `Фото сохранены не все: ${saved} из ${total}.`, tone: "error" };
      }
      return null;
    }
    case "look": {
      const photos = Array.isArray(step.photos) ? step.photos.map(asRecord) : [];
      if (photos.length === 0) {
        return { text: "Не удалось рассмотреть фото.", tone: "error" };
      }
      const seen = photos.map((photo) => {
        const shot = asText(photo?.shot);
        const title = asText(photo?.title);
        const kind = shot ? (SHOTS[shot] ?? shot) : "неизвестно что";
        return title ? `${kind} «${title}»` : kind;
      });
      return { text: `Рассмотрел фото: ${seen.join(", ")}.`, tone: "normal" };
    }
    case "photo_reply": {
      return step.outcome === "receipt"
        ? {
            text: "Это похоже на чек: оплату бот не подтверждает, диалог передан сотруднику.",
            tone: "warn",
          }
        : { text: "Товара на фото нет, бот попросил уточнить.", tone: "muted" };
    }
    case "guard_in": {
      if (step.flagged === true) {
        return {
          text: "Запрос похож на посторонний — поиск по каталогу пропущен.",
          tone: "warn",
        };
      }
      return null;
    }
    case "gate": {
      if (step.ok === true) return null;
      if (step.reason === "no_balance") {
        return {
          text: "Баланс закончился, бот ответил шаблоном без модели.",
          tone: "warn",
        };
      }
      if (step.reason === "rate_limit") {
        return {
          text: "Покупатель превысил лимит ответов в час, бот ответил шаблоном.",
          tone: "warn",
        };
      }
      return {
        text: "Сработало ограничение перед ответом, отправлен шаблон без модели.",
        tone: "warn",
      };
    }
    case "understand": {
      const intentKey = asText(step.intent);
      const intent = intentKey ? (INTENTS[intentKey] ?? intentKey) : "не определён";
      const langKey = asText(step.lang);
      const lang = langKey ? (LANGS[langKey] ?? langKey) : null;
      const sourceKey = asText(step.source);
      const source = sourceKey ? (UNDERSTAND_SOURCES[sourceKey] ?? sourceKey) : null;
      const details: string[] = [];
      if (lang) details.push(`язык: ${lang}`);
      if (source) details.push(source);
      if (step.complexity === "high") details.push("сложный запрос");
      if (step.follow_up === true) details.push("уточнение по прошлому товару");
      const kbQuery = asText(step.kb_query);
      if (kbQuery) details.push(`вопрос об условиях: «${kbQuery}»`);
      const slotsText = formatSlots(step.slots);
      if (slotsText) details.push(slotsText);
      return {
        text: `Понял запрос: ${intent}${details.length ? ` (${details.join("; ")})` : ""}.`,
        tone: "normal",
      };
    }
    case "retrieve": {
      const found = stringList(step.found);
      const query = asText(step.query);
      const budgetVal = asNumber(step.budget_max);
      const budget = budgetVal !== null ? `, бюджет до ${money(budgetVal)}` : "";
      const weak = hasWeakFlag(step);
      const relaxed = stringList(step.relaxed);
      const queryPart = query ? ` «${query}»` : "";
      let text = found.length
        ? `Искал в каталоге${queryPart}${budget}. Нашёл: ${found.join(", ")}${weak ? " — найдено неуверенно" : ""}.`
        : `Искал в каталоге${queryPart}${budget}. Ничего не нашёл.`;
      if (relaxed.length) text += ` ${relaxed.join(" ")}`;
      return {
        text,
        tone: found.length === 0 || weak ? "warn" : "normal",
      };
    }
    case "kb": {
      const found = stringList(step.found);
      const query = asText(step.query);
      const queryPart = query ? ` «${query}»` : "";
      return found.length
        ? {
            text: `Искал в базе знаний${queryPart} и нашёл подходящие записи: ${found.length}.`,
            tone: "normal",
          }
        : {
            text: `Искал в базе знаний${queryPart}. Ничего не нашёл.`,
            tone: "warn",
          };
    }
    case "order": {
      const parts = ["Начал оформлять заказ"];
      const sku = asText(step.sku);
      const deliveryTime = asText(step.delivery_time);
      if (sku) parts.push(`артикул ${sku}`);
      if (deliveryTime) parts.push(`доставка: ${deliveryTime}`);
      return { text: `${parts.join(", ")}.`, tone: "normal" };
    }
    case "handoff":
      return { text: "Покупатель попросил менеджера, диалог передан.", tone: "warn" };
    case "respond": {
      if (step.source === "no_llm") {
        return {
          text: "Модель недоступна, отправлен стандартный ответ без модели.",
          tone: "warn",
        };
      }
      if (asText(step.error)) {
        return { text: "Ошибка модели при подготовке ответа.", tone: "error" };
      }
      const notes: string[] = [];
      if (step.retry === true) notes.push("повторно после проверки");
      const toolCalls = stringList(step.tool_calls).map((name) => TOOLS[name] ?? name);
      if (toolCalls.length) notes.push(`доп. действия: ${toolCalls.join(", ")}`);
      const thinking = asText(step.thinking);
      if (thinking) notes.push(`размышления: ${THINKING_LABELS[thinking] ?? thinking}`);
      return {
        text: `Составил ответ${notes.length ? ` (${notes.join("; ")})` : ""}.`,
        tone: step.retry === true ? "warn" : "normal",
      };
    }
    case "tools": {
      const calls = Array.isArray(step.calls) ? step.calls : [];
      const labels: string[] = [];
      let failed = false;
      for (const item of calls) {
        const call = asRecord(item);
        const name = asText(call?.name);
        if (!name) continue;
        const label = TOOLS[name] ?? name;
        if (call?.ok === false) {
          failed = true;
          labels.push(`${label} (не удалось)`);
        } else {
          labels.push(label);
        }
      }
      return labels.length
        ? { text: `Дополнительно: ${labels.join(", ")}.`, tone: failed ? "warn" : "normal" }
        : null;
    }
    case "guard_out": {
      if (step.ok === true) {
        const amounts = numberList(step.amounts).map((amount) => money(amount));
        const skus = stringList(step.skus);
        const parts: string[] = [
          amounts.length
            ? `Проверил суммы по каталогу: ${amounts.join(", ")}.`
            : "Проверил ответ: лишних сумм из каталога нет.",
        ];
        if (skus.length) parts.push(`Артикулы: ${skus.join(", ")}.`);
        if (step.promised_manager === true) {
          parts.push("Бот пообещал уточнить у менеджера — диалог передан.");
        }
        return {
          text: parts.join(" "),
          tone: step.promised_manager === true ? "warn" : "normal",
        };
      }
      const errors = stringList(step.errors);
      return {
        text: `Проверка не пройдена: ${errors.join("; ") || "сумма не совпала с каталогом"}. Ответ переписан.`,
        tone: "warn",
      };
    }
    case "fallback":
      return {
        text: "Точный ответ не получился, поэтому бот сказал, что уточнит у менеджера.",
        tone: "warn",
      };
    case "send": {
      if (step.failed_turn === true) {
        return {
          text: "Сбой обработки хода — диалог передан менеджеру.",
          tone: "error",
        };
      }
      if (step.delivered === false) {
        if (sandbox) {
          return { text: "Ответ показан в песочнице.", tone: "muted" };
        }
        const errorText = asText(step.error);
        return {
          text: `Не доставлено: ${errorText ?? "канал недоступен"}.`,
          tone: "error",
        };
      }
      const cards = asNumber(step.cards);
      if (step.delivered === true && cards !== null && cards > 0) {
        return { text: `Отправлено покупателю (карточек товара: ${cards}).`, tone: "normal" };
      }
      return null;
    }
    case "campaign":
      return { text: "Сообщение из раздела «Рассылки».", tone: "normal" };
    case "followup":
      return step.user_id
        ? {
            text: "Напоминание покупателю: отправил менеджер из раздела «Автоматизации».",
            tone: "normal",
          }
        : {
            text: "Напоминание покупателю: отправила автоматизация «Возврат покупателя».",
            tone: "normal",
          };
    case "meter": {
      const parts: string[] = [];
      if (step.unanswered === true) {
        parts.push("Вопрос записан в «Бот не знал ответа».");
      }
      const charge = asRecord(step.charge);
      const chargedKzt = asNumber(charge?.charged_kzt);
      const priceKzt = asNumber(charge?.price_kzt);
      if (chargedKzt !== null) {
        if (priceKzt !== null && chargedKzt < priceKzt) {
          parts.push(`Списано ${money(chargedKzt)} из ${money(priceKzt)} (остаток баланса).`);
        } else {
          parts.push(`Списано ${money(chargedKzt)}.`);
        }
      }
      if (!parts.length) return null;
      return { text: parts.join(" "), tone: step.unanswered === true ? "warn" : "normal" };
    }
    default: {
      const label = node ? `Шаг «${node}»` : "Дополнительный шаг";
      if (step.ok === false || asText(step.error)) {
        return { text: `${label}: завершился с замечанием.`, tone: "warn" };
      }
      return { text: `${label}.`, tone: "muted" };
    }
  }
}

export function summarizeTrace(input: TraceInput): TraceSummary {
  const { steps, model, latencyMs, tokensIn, tokensOut, cachedTokens, modelCalls, delivered } =
    input;
  const isEmpty =
    steps.length === 0 &&
    !model &&
    latencyMs == null &&
    modelCalls == null &&
    tokensIn == null &&
    tokensOut == null;

  const findStep = (name: string) => steps.find((step) => step.node === name);
  const understandStep = findStep("understand");
  const transcribeStep = findStep("transcribe");
  const gateStep = findStep("gate");
  const respondSteps = steps.filter((step) => step.node === "respond");
  const retrieveSteps = steps.filter((step) => step.node === "retrieve");
  const kbSteps = steps.filter((step) => step.node === "kb");
  const guardOutSteps = steps.filter((step) => step.node === "guard_out");
  const toolsSteps = steps.filter((step) => step.node === "tools");
  const fallbackStep = findStep("fallback");
  const sendStep = findStep("send");
  const meterStep = findStep("meter");

  const sandbox = meterStep?.sandbox === true;
  const charge = asRecord(meterStep?.charge);
  const chargeKzt = asNumber(charge?.charged_kzt);
  const priceKzt = asNumber(charge?.price_kzt);

  const unanswered = meterStep?.unanswered === true;
  const noModel =
    modelCalls === 0 ||
    respondSteps.some((step) => step.source === "no_llm") ||
    gateStep?.ok === false;
  const hasError =
    (delivered === false && !sandbox) ||
    (sendStep?.delivered === false && !sandbox) ||
    sendStep?.failed_turn === true ||
    respondSteps.some((step) => Boolean(asText(step.error))) ||
    transcribeStep?.failed === true ||
    Boolean(fallbackStep);
  const isShortcut = understandStep?.source === "shortcut";
  const isWeak = retrieveSteps.some(hasWeakFlag);

  const reasons: TraceReason[] = [];

  if (sendStep?.failed_turn === true) {
    reasons.push({
      tone: "error",
      text: "Бот не смог завершить обработку и передал диалог менеджеру.",
    });
  } else if ((delivered === false || sendStep?.delivered === false) && !sandbox) {
    reasons.push({
      tone: "error",
      text: "Ответ не доставлен покупателю в канал.",
    });
  }
  if (transcribeStep?.failed === true) {
    reasons.push({
      tone: "error",
      text: "Голосовое сообщение не удалось распознать.",
    });
  }
  if (respondSteps.some((step) => Boolean(asText(step.error)))) {
    reasons.push({
      tone: "error",
      text: "Во время генерации ответа произошла ошибка модели.",
    });
  }
  if (fallbackStep) {
    reasons.push({
      tone: "warn",
      text: "Ответ не прошёл проверку по каталогу, поэтому диалог передан менеджеру.",
    });
  }
  if (gateStep?.ok === false) {
    reasons.push({
      tone: "warn",
      text:
        gateStep.reason === "no_balance"
          ? "Закончился баланс магазина — сработал шаблон без модели."
          : "Превышен часовой лимит ответов — сработал шаблон без модели.",
    });
  }
  if (respondSteps.some((step) => step.source === "no_llm")) {
    reasons.push({
      tone: "warn",
      text: "Модель была недоступна — отправлен стандартный ответ.",
    });
  }
  if (isWeak) {
    reasons.push({
      tone: "warn",
      text: "В каталоге найдены только неуверенные совпадения.",
    });
  }
  if (unanswered) {
    const nothingInCatalog =
      retrieveSteps.length > 0 &&
      retrieveSteps.every((step) => stringList(step.found).length === 0);
    const nothingInKb =
      kbSteps.length > 0 && kbSteps.every((step) => stringList(step.found).length === 0);
    const promised = guardOutSteps.some((step) => step.promised_manager === true);
    let reasonText = "Ход отмечен в «Бот не знал ответа».";
    if (promised) {
      reasonText = "Бот пообещал уточнить у менеджера — вопрос попал в «Бот не знал ответа».";
    } else if (isWeak) {
      reasonText = "Точного совпадения в каталоге нет — вопрос попал в «Бот не знал ответа».";
    } else if (nothingInCatalog || nothingInKb) {
      reasonText =
        "Нужной информации не нашлось в каталоге и базе знаний — вопрос попал в «Бот не знал ответа».";
    }
    reasons.push({ tone: "warn", text: reasonText });
  }

  if (isShortcut) {
    reasons.push({
      tone: "info",
      text: "Дешевле: приветствие или благодарность разобраны правилом, без вызова модели.",
    });
  } else if (understandStep?.source === "heuristic" && !noModel) {
    reasons.push({
      tone: "info",
      text: "Понимание запроса разобрано по правилам без вызова модели.",
    });
  }
  if (transcribeStep?.hinted === true && transcribeStep?.failed !== true) {
    reasons.push({
      tone: "info",
      text: "Голосовое сообщение распознано с подсказками из каталога.",
    });
  }
  if (understandStep?.complexity === "high") {
    reasons.push({
      tone: "info",
      text: "Дороже: сложный запрос, подключена более сильная модель.",
    });
  }
  if (
    respondSteps.some((step) => step.retry === true) ||
    guardOutSteps.some((s) => s.ok === false)
  ) {
    reasons.push({
      tone: "info",
      text: "Дороже: ответ переписывался после проверки цен и правил.",
    });
  }
  if (toolsSteps.length > 0) {
    reasons.push({
      tone: "info",
      text: "Дороже: бот делал дополнительные запросы к инструментам.",
    });
  }
  if (cachedTokens !== null && cachedTokens !== undefined && cachedTokens > 0) {
    reasons.push({
      tone: "info",
      text: `Экономия: ${count(cachedTokens)} входных токенов взяты из кэша.`,
    });
  }

  let status: TraceSummary["status"] = "normal";
  let statusLabel: string | null = null;
  if (hasError) {
    status = "error";
    statusLabel = "сбой";
  } else if (unanswered || isWeak) {
    status = "unanswered";
    statusLabel = isWeak && !unanswered ? "неуверенно" : "не знал ответа";
  } else if (isShortcut) {
    status = "shortcut";
    statusLabel = "простой ход";
  }

  const lines = steps
    .map((step) => describeStep(step, { sandbox }))
    .filter((line): line is TraceLine => line !== null);

  return {
    isEmpty,
    status,
    statusLabel,
    noModel,
    chargeKzt,
    priceKzt,
    reasons,
    lines,
  };
}
