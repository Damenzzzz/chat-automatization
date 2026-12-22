export type LedgerRow = {
  type: "topup" | "charge" | "refund";
  amount_kzt: number;
  created_at: string;
};

export type LedgerDay<T extends LedgerRow> = {
  key: string;
  /** Ответы бота за день одной строкой: их бывает сотни. */
  charges: { count: number; total: number; last: string } | null;
  items: T[];
};

function dayKey(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date(iso));
}

/** Операции по дням магазина в порядке, в котором пришли (новые сверху). */
export function groupLedgerByDay<T extends LedgerRow>(
  rows: T[],
  timeZone = "Asia/Almaty",
): LedgerDay<T>[] {
  const days: LedgerDay<T>[] = [];
  for (const row of rows) {
    const key = dayKey(row.created_at, timeZone);
    let day = days.at(-1);
    if (day?.key !== key) {
      day = { key, charges: null, items: [] };
      days.push(day);
    }
    if (row.type === "charge") {
      day.charges ??= { count: 0, total: 0, last: row.created_at };
      day.charges.count += 1;
      day.charges.total += row.amount_kzt;
    } else {
      day.items.push(row);
    }
  }
  return days;
}

export function dayTitle(key: string, now = new Date(), timeZone = "Asia/Almaty"): string {
  const today = dayKey(now.toISOString(), timeZone);
  const yesterday = dayKey(new Date(now.getTime() - 86_400_000).toISOString(), timeZone);
  if (key === today) return "Сегодня";
  if (key === yesterday) return "Вчера";
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, 12));
  const sameYear = key.slice(0, 4) === today.slice(0, 4);
  return new Intl.DateTimeFormat("ru-RU", {
    day: "numeric",
    month: "long",
    year: sameYear ? undefined : "numeric",
    timeZone: "UTC",
  }).format(date);
}
