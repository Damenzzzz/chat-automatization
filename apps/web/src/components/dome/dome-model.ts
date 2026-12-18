import { CHANNEL_NAMES, LEAD_STATUS, customerName } from "@/components/dialogs/labels";
import type { Schemas } from "@/lib/api/client";
import { waitedFor } from "@/lib/format";

export const SECTORS = ["whatsapp", "instagram", "telegram", "web"] as const;
export const POLES_PER_SECTOR = 12;
export const POLES = SECTORS.length * POLES_PER_SECTOR;
export const MAX_BEADS = 60;

const DAY_MS = 86_400_000;

export type Tone = "waiting" | "human" | "bot" | "done";

export type Bead = {
  id: string;
  sector: number;
  pole: number;
  height: number;
  tone: Tone;
  name: string;
  note: string;
  channel: string;
  status: string;
};

export type Sector = { key: string; label: string; count: number; waiting: number };

export type Dome = {
  beads: Bead[];
  sectors: Sector[];
  totals: Record<Tone, number>;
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

function unit(id: string): number {
  let hash = 2166136261;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967296;
}

function toneOf(row: Row): Tone {
  if (row.waiting) return "waiting";
  if (row.lead_status === "done") return "done";
  return row.mode === "human" ? "human" : "bot";
}

function heightOf(row: Row): number {
  const jitter = unit(row.id);
  if (row.lead_status === "done") return 0.9 + jitter * 0.06;
  if (row.lead_status === "new" || row.lead_status === "in_progress") return 0.56 + jitter * 0.16;
  return 0.2 + jitter * 0.22;
}

function statusOf(row: Row, tone: Tone, now: number): string {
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

function placeOnPoles(beads: Bead[]) {
  const taken = SECTORS.map(() => new Set<number>());
  for (const bead of [...beads].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const wanted = Math.floor(unit(`pole:${bead.id}`) * POLES_PER_SECTOR);
    let slot = wanted;
    for (let step = 1; taken[bead.sector].has(slot) && step < POLES_PER_SECTOR; step += 1) {
      slot = (wanted + step) % POLES_PER_SECTOR;
    }
    taken[bead.sector].add(slot);
    bead.pole = bead.sector * POLES_PER_SECTOR + slot;
  }
}

export function buildDome(rows: Row[], now = Date.now()): Dome {
  const sectors: Sector[] = SECTORS.map((key) => ({
    key,
    label: CHANNEL_NAMES[key] ?? key,
    count: 0,
    waiting: 0,
  }));
  const totals: Record<Tone, number> = { waiting: 0, human: 0, bot: 0, done: 0 };
  const beads: Bead[] = [];

  for (const row of rows) {
    if (beads.length >= MAX_BEADS) break;
    const sector = SECTORS.indexOf(row.channel as (typeof SECTORS)[number]);
    if (sector < 0 || !isRecent(row, now)) continue;
    const tone = toneOf(row);
    sectors[sector].count += 1;
    if (tone === "waiting") sectors[sector].waiting += 1;
    totals[tone] += 1;
    beads.push({
      id: row.id,
      sector,
      pole: 0,
      height: heightOf(row),
      tone,
      name: customerName(row),
      note: row.preview ?? "",
      channel: sectors[sector].label,
      status: statusOf(row, tone, now),
    });
  }
  placeOnPoles(beads);
  return { beads, sectors, totals };
}
