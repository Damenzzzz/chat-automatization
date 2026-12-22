import { CHANNEL_NAMES, LEAD_STATUS, customerName } from "@/components/dialogs/labels";
import type { Schemas } from "@/lib/api/client";
import { waitedFor } from "@/lib/format";

import type { GuestTone } from "./layout";

/** Больше фигурок сцена показывает тесно, а телефон рисует медленно. */
export const MAX_GUESTS = 28;

const DAY_MS = 86_400_000;

export type ShopGuest = {
  id: string;
  tone: GuestTone;
  name: string;
  note: string;
  channel: string;
  status: string;
};

export type Crowd = {
  guests: ShopGuest[];
  channels: { key: string; label: string; count: number }[];
  totals: Record<GuestTone, number>;
};

type Row = Pick<
  Schemas["ConversationRow"],
  | "id"
  | "channel"
  | "customer_name"
  | "customer_phone"
  | "mode"
  | "last_message_at"
  | "preview"
  | "waiting"
  | "lead_status"
>;

const PRIORITY: Record<GuestTone, number> = { waiting: 0, human: 1, bot: 2, done: 3 };

function toneOf(row: Row): GuestTone {
  if (row.waiting) return "waiting";
  if (row.lead_status === "done") return "done";
  return row.mode === "human" ? "human" : "bot";
}

function statusOf(row: Row, tone: GuestTone, now: number): string {
  if (tone === "waiting") return `ждёт вас ${waitedFor(row.last_message_at, now)}`.trim();
  if (tone === "done") return "заказ выполнен";
  const lead = row.lead_status ? LEAD_STATUS[row.lead_status] : undefined;
  if (lead && row.lead_status !== "cancelled") return `заявка: ${lead.toLowerCase()}`;
  return tone === "human" ? "ведёт менеджер" : "ведёт бот";
}

function isRecent(row: Row, now: number): boolean {
  if (row.waiting) return true;
  if (!row.last_message_at) return false;
  return now - new Date(row.last_message_at).getTime() <= DAY_MS;
}

/** В демо время не идёт: сутки считаем от последнего сообщения, иначе у лавки пусто. */
export function lastMessage(rows: Pick<Row, "last_message_at">[]): number | undefined {
  const times = rows.flatMap((row) =>
    row.last_message_at ? [new Date(row.last_message_at).getTime()] : [],
  );
  return times.length ? Math.max(...times) : undefined;
}

/** Покупатели за сутки и все, кто ждёт. Считаем всех, показываем самых важных. */
export function gather(rows: Row[], now = Date.now()): Crowd {
  const totals: Record<GuestTone, number> = { waiting: 0, human: 0, bot: 0, done: 0 };
  const byChannel = new Map<string, number>();
  const guests: ShopGuest[] = [];
  for (const row of rows) {
    if (!row.channel || !isRecent(row, now)) continue;
    const tone = toneOf(row);
    totals[tone] += 1;
    byChannel.set(row.channel, (byChannel.get(row.channel) ?? 0) + 1);
    guests.push({
      id: row.id,
      tone,
      name: customerName(row),
      note: row.preview ?? "",
      channel: CHANNEL_NAMES[row.channel] ?? row.channel,
      status: statusOf(row, tone, now),
    });
  }
  return {
    guests: guests.sort((a, b) => PRIORITY[a.tone] - PRIORITY[b.tone]).slice(0, MAX_GUESTS),
    channels: [...byChannel].map(([key, count]) => ({
      key,
      label: CHANNEL_NAMES[key] ?? key,
      count,
    })),
    totals,
  };
}
