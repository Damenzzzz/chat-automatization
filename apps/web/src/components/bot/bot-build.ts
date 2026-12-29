import { balanceLine, type BotState } from "@/components/shell/bot-state";
import { count, fullDate, plural } from "@/lib/format";

export type PartKey = "knows" | "speaks" | "checked" | "answers" | "acts";
export type PartState = "ready" | "attention" | "missing";
export type PartTarget = { href: string } | { open: "profile" | "check" | "site" };

export type Part = {
  key: PartKey;
  title: string;
  state: PartState;
  text: string;
  target: PartTarget;
  /** Что сделать, если часть не готова. */
  step?: { label: string; why: string };
};

const amount = (value: number, one: string, few: string, many: string) =>
  `${count(value)} ${plural(value, one, few, many)}`;

function knows({ products, knowledge }: BotState): Part {
  const part = { key: "knows" as const, title: "Знает" };
  if (products.total === 0)
    return {
      ...part,
      state: "missing",
      text: "Каталог пуст",
      target: { href: "/products" },
      step: {
        label: "Добавить товары",
        why: "Бот называет цены и наличие только из каталога, а он пока пуст.",
      },
    };
  const text = [
    amount(products.total, "позиция", "позиции", "позиций"),
    knowledge.total
      ? amount(knowledge.total, "статья", "статьи", "статей") + " в базе знаний"
      : "база знаний пуста",
  ].join(", ");
  if (knowledge.unanswered > 0)
    return {
      ...part,
      state: "attention",
      text: `${text}. Без ответа: ${amount(knowledge.unanswered, "вопрос", "вопроса", "вопросов")}`,
      target: { href: "/knowledge" },
      step: {
        label: "Ответить на вопросы",
        why: `Покупатели спросили то, чего бот не знает: ${amount(knowledge.unanswered, "вопрос", "вопроса", "вопросов")}. Ответьте один раз, дальше он справится сам.`,
      },
    };
  if (products.without_price > 0)
    return {
      ...part,
      state: "attention",
      text: `${text}. Без цены: ${count(products.without_price)}`,
      target: { href: "/products" },
      step: {
        label: "Указать цены",
        why: `У ${amount(products.without_price, "позиции", "позиций", "позиций")} нет цены. О ней бот спросит менеджера.`,
      },
    };
  return { ...part, state: "ready", text, target: { href: "/products" } };
}

function speaks({ profile }: BotState): Part {
  const part = {
    key: "speaks" as const,
    title: "Говорит",
    target: { open: "profile" } as const,
  };
  if (!profile)
    return {
      ...part,
      state: "missing",
      text: "Тон и правила не заданы",
      step: {
        label: "Задать характер",
        why: "Выберите тон и впишите доставку, оплату и скидки: это спрашивают чаще всего.",
      },
    };
  return {
    ...part,
    state: "ready",
    text: `Тон и правила сохранены ${fullDate(profile.saved_at)}`,
  };
}

function checked({ check }: BotState): Part {
  const part = {
    key: "checked" as const,
    title: "Проверен",
    target: { open: "check" } as const,
  };
  if (!check)
    return {
      ...part,
      state: "missing",
      text: "Проверки ещё не было",
      step: {
        label: "Проверить бота",
        why: "Зададим вопросы по вашему каталогу и покажем, где бот ошибся.",
      },
    };
  const text = `Верных ответов ${count(check.correct)} из ${count(check.total)}`;
  if (check.outdated)
    return {
      ...part,
      state: "attention",
      text: `${text}, но характер с тех пор изменился`,
      step: {
        label: "Проверить заново",
        why: "После последней проверки вы меняли характер бота.",
      },
    };
  if (check.correct < check.total)
    return {
      ...part,
      state: "attention",
      text,
      step: {
        label: "Разобрать ошибки",
        why: `На ${amount(check.total - check.correct, "вопрос", "вопроса", "вопросов")} проверки бот ответил неверно.`,
      },
    };
  return { ...part, state: "ready", text };
}

function answers(state: BotState): Part {
  const { channels, status } = state;
  const part = { key: "answers" as const, title: "Отвечает" };
  if (status === "no_balance")
    return {
      ...part,
      state: "missing",
      text: "Баланс закончился",
      target: { href: "/balance" },
      step: {
        label: "Пополнить баланс",
        why: "Пока баланс пуст, бот молчит и передаёт все диалоги вам.",
      },
    };
  if (channels.broken > 0)
    return {
      ...part,
      state: channels.working > 0 ? "attention" : "missing",
      text: `Нет связи: ${amount(channels.broken, "канал", "канала", "каналов")}`,
      target: { href: "/channels" },
      step: {
        label: "Починить канал",
        why: "Один из каналов потерял связь, сообщения оттуда не доходят.",
      },
    };
  if (channels.working === 0 && channels.paused === 0)
    return {
      ...part,
      state: "missing",
      text: "Каналы не подключены",
      target: { href: "/channels" },
      step: {
        label: "Подключить канал",
        why: "Покупатели ещё не могут написать боту. Быстрее всего подключить сайт или Telegram.",
      },
    };
  if (status === "paused" || channels.working === 0)
    return {
      ...part,
      state: "attention",
      text: status === "paused" ? "Бот на паузе" : "Все каналы на паузе",
      target: { href: status === "paused" ? "/dialogs" : "/channels" },
      step: {
        label: status === "paused" ? "Перейти к диалогам" : "Открыть каналы",
        why:
          status === "paused"
            ? "Вы поставили бота на паузу. Включить его можно кнопкой в меню."
            : "Каналы подключены, но стоят на паузе.",
      },
    };
  return {
    ...part,
    state: "ready",
    text: `${amount(channels.working, "канал", "канала", "каналов")}. ${balanceLine(state)}`,
    target: { href: "/channels" },
  };
}

function acts({ chains }: BotState): Part {
  const part = { key: "acts" as const, title: "Действует", target: { href: "/services" } };
  if (chains.enabled === 0)
    return {
      ...part,
      state: "missing",
      text: "Цепочки выключены",
      step: {
        label: "Включить цепочки",
        why: "Бот может сам напомнить о заказе, предупредить об остатках и вернуть покупателя.",
      },
    };
  return {
    ...part,
    state: "ready",
    text: `Работает ${amount(chains.enabled, "цепочка", "цепочки", "цепочек")} из ${count(chains.total)}`,
  };
}

export function botParts(state: BotState): Part[] {
  return [knows(state), speaks(state), checked(state), answers(state), acts(state)];
}

const VITAL: PartKey[] = ["knows", "speaks", "answers"];

/** Одно следующее дело: сначала то, без чего бот не работает, потом остальное по порядку. */
export function nextPart(parts: Part[]): Part | null {
  return (
    parts.find((part) => part.state === "missing" && VITAL.includes(part.key)) ??
    parts.find((part) => part.state !== "ready") ??
    null
  );
}
