import useSWR from "swr";

import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, money, plural } from "@/lib/format";

import { useSession } from "./session";

export type BotState = Schemas["BotStateOut"];

export const BOT_STATE_KEY = "/bot-state";

/** Один ответ на вопрос «отвечает ли бот» для меню, «Сегодня», каналов и сборки. */
export function useBotState() {
  const { me, isAdmin } = useSession();
  return useSWR(me && !isAdmin ? BOT_STATE_KEY : null, () => unwrap(api.GET("/bot-state")), {
    refreshInterval: 60_000,
  });
}

export const BOT_TITLES: Record<BotState["status"], string> = {
  answering: "Бот отвечает",
  paused: "Бот на паузе",
  no_channel: "Бот не подключён",
  no_balance: "Бот молчит",
};

export function balanceLine(state: Pick<BotState, "balance_kzt" | "days_left">): string {
  const { balance_kzt: balance, days_left: days } = state;
  if (days === null || days === undefined || balance <= 0) return `На балансе ${money(balance)}`;
  if (days === 0) return `${money(balance)}, меньше чем на день`;
  if (days > 365) return `${money(balance)}, хватит больше чем на год`;
  return `${money(balance)}, хватит на ${count(days)} ${plural(days, "день", "дня", "дней")}`;
}
