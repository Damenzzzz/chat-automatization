import type { BotState } from "@/components/shell/bot-state";
import type { Schemas } from "@/lib/api/client";
import { plural } from "@/lib/format";

type Channel = Schemas["ChannelOut"];

export type Tone = "error" | "paused" | "waiting" | "ok" | "off" | "soon";

export type Kind = "telegram" | "web" | "whatsapp" | "instagram";

export type ChannelState = {
  kind: Kind;
  title: string;
  tone: Tone;
  label: string;
  hint: string;
  action: string | null;
};

const TITLES: Record<Kind, string> = {
  telegram: "Telegram",
  web: "Сайт",
  whatsapp: "WhatsApp",
  instagram: "Instagram",
};

const SETUP: Record<Kind, string> = {
  telegram: "Около 5 минут: нужен только токен от @BotFather.",
  web: "Около 5 минут: вставить одну строку кода на сайт.",
  whatsapp: "30–60 минут через ваше приложение Meta.",
  instagram: "Появится, когда Meta одобрит наше приложение.",
};

function toneOf(channel: Channel): Tone {
  if (channel.status === "error") return "error";
  if (channel.paused) return "paused";
  if (channel.status === "active") return "ok";
  return "waiting";
}

/** Канал исправен, а бот всё равно молчит: причина общая для магазина. */
const SILENT: Partial<Record<BotState["status"], string>> = {
  paused: "Канал подключён, но бот на паузе: отвечает менеджер.",
  no_balance: "Канал подключён, но баланс закончился: отвечает менеджер.",
};

export const RANK: Record<Tone, number> = {
  error: 0,
  paused: 1,
  waiting: 2,
  ok: 3,
  off: 4,
  soon: 5,
};

export function stateOf(kind: Kind, channels: Channel[], bot?: BotState["status"]): ChannelState {
  const base = { kind, title: TITLES[kind] };
  if (kind === "instagram") {
    return { ...base, tone: "soon", label: "Скоро", hint: SETUP.instagram, action: null };
  }
  if (channels.length === 0) {
    return { ...base, tone: "off", label: "Не подключён", hint: SETUP[kind], action: "Подключить" };
  }
  const tone = channels.map(toneOf).sort((a, b) => RANK[a] - RANK[b])[0];
  switch (tone) {
    case "error":
      return {
        ...base,
        tone,
        label: "Сломался",
        hint: "Бот не получает сообщения из этого канала.",
        action: "Исправить",
      };
    case "paused":
      return {
        ...base,
        tone,
        label: "На паузе",
        hint: "Сообщения приходят, но бот молчит: отвечает менеджер.",
        action: "Возобновить",
      };
    case "waiting":
      return {
        ...base,
        tone,
        label: "Ждёт проверки",
        hint: "Ключи сохранены. Осталось настроить вебхук и проверить подключение.",
        action: "Проверить",
      };
    default: {
      const many = kind === "web" && channels.length > 1;
      return {
        ...base,
        tone: "ok",
        label: "Работает",
        hint:
          (bot && SILENT[bot]) ??
          (many
            ? `Бот отвечает на ${channels.length} ${plural(channels.length, "сайте", "сайтах", "сайтах")}.`
            : "Бот отвечает покупателям."),
        action: null,
      };
    }
  }
}

export function channelStates(channels: Channel[], bot?: BotState["status"]): ChannelState[] {
  const kinds: Kind[] = ["telegram", "web", "whatsapp", "instagram"];
  return kinds
    .map((kind) => {
      const own = channels.filter((channel) => channel.type === kind);
      return stateOf(kind, kind === "web" ? own : own.slice(-1), bot);
    })
    .sort((a, b) => RANK[a.tone] - RANK[b.tone]);
}
