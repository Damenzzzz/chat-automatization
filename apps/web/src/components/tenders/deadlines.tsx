"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { Empty, LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { StageTag } from "./lot-list";

const ZONE = "Asia/Almaty";
const MONTHS = [
  "январь",
  "февраль",
  "март",
  "апрель",
  "май",
  "июнь",
  "июль",
  "август",
  "сентябрь",
  "октябрь",
  "ноябрь",
  "декабрь",
];

type Month = { year: number; month: number };

/** Граница месяца по Алматы (UTC+5, без перехода на летнее время). */
export function monthRange({ year, month }: Month): { from: string; to: string } {
  const from = new Date(Date.UTC(year, month, 1) - 5 * 3600_000);
  const to = new Date(Date.UTC(year, month + 1, 1) - 5 * 3600_000);
  return { from: from.toISOString(), to: to.toISOString() };
}

export function localDay(value: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: ZONE }).format(new Date(value));
}

function dayTitle(day: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "long",
  }).format(new Date(`${day}T00:00:00Z`));
}

function time(value: string): string {
  return new Intl.DateTimeFormat("ru-RU", {
    timeZone: ZONE,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(value));
}

export function groupByDay(items: Schemas["TenderRow"][]): [string, Schemas["TenderRow"][]][] {
  const groups = new Map<string, Schemas["TenderRow"][]>();
  for (const item of items) {
    if (!item.deadline_at) continue;
    const day = localDay(item.deadline_at);
    groups.set(day, [...(groups.get(day) ?? []), item]);
  }
  return [...groups.entries()];
}

function thisMonth(now = new Date()): Month {
  const [year, month] = localDay(now.toISOString()).split("-").map(Number);
  return { year, month: month - 1 };
}

function shift({ year, month }: Month, by: number): Month {
  const total = year * 12 + month + by;
  return { year: Math.floor(total / 12), month: total % 12 };
}

export function DeadlineCalendar() {
  const [month, setMonth] = useState<Month>(() => thisMonth());
  const range = monthRange(month);
  const query = {
    sort: "deadline" as const,
    open_only: true,
    limit: 100,
    deadline_from: range.from,
    deadline_to: range.to,
  };
  const { data, error, isLoading, mutate } = useSWR(
    `/tenders?calendar=${month.year}-${month.month}`,
    () => unwrap(api.GET("/tenders", { params: { query } })),
    { keepPreviousData: true },
  );
  const today = localDay(new Date().toISOString());
  const groups = groupByDay(data?.items ?? []);
  const title = `${MONTHS[month.month]} ${month.year}`;

  return (
    <div>
      <div className="mb-3 flex items-center gap-2">
        <Button
          variant="ghost"
          className="w-11 px-0"
          aria-label="Предыдущий месяц"
          onClick={() => setMonth(shift(month, -1))}
        >
          <ChevronLeft aria-hidden />
        </Button>
        <h3 className="min-w-40 text-center text-xl first-letter:uppercase" aria-live="polite">
          {title}
        </h3>
        <Button
          variant="ghost"
          className="w-11 px-0"
          aria-label="Следующий месяц"
          onClick={() => setMonth(shift(month, 1))}
        >
          <ChevronRight aria-hidden />
        </Button>
        <Button variant="secondary" className="ml-auto" onClick={() => setMonth(thisMonth())}>
          Сегодня
        </Button>
      </div>
      {isLoading && !data && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && groups.length === 0 && (
        <Empty title="В этом месяце сроков нет">
          Здесь видны лоты, по которым ещё идёт работа: новые, отложенные, заявка готовится или
          подана.
        </Empty>
      )}
      {groups.length > 0 && (
        <ol className="overflow-hidden panel">
          {groups.map(([day, items]) => (
            <li key={day} className="border-b border-line last:border-b-0">
              <h4
                className={cn(
                  "flex flex-wrap items-baseline gap-x-3 px-4 pt-4 pb-1 text-base first-letter:uppercase sm:px-5",
                  day < today && "text-steel",
                )}
              >
                {dayTitle(day)}
                {day === today && (
                  <span className="rounded-sm bg-sun px-1.5 py-0.5 font-sans text-xs font-semibold text-ink">
                    сегодня
                  </span>
                )}
                {day < today && (
                  <span className="font-sans text-xs font-normal">приём закончился</span>
                )}
              </h4>
              <ul className="divide-y divide-line">
                {items.map((tender) => (
                  <li key={tender.id}>
                    <Link
                      href={`/tenders?id=${tender.id}`}
                      className="grid min-h-11 grid-cols-[3.5rem_minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 px-4 py-2.5 hover:bg-mist sm:grid-cols-[3.5rem_minmax(0,1fr)_9rem_8rem] sm:px-5"
                    >
                      <span className="font-semibold tnum">{time(tender.deadline_at ?? "")}</span>
                      <span className="min-w-0 wrap-anywhere">{tender.title}</span>
                      <span className="text-right text-sm whitespace-nowrap tnum">
                        {tender.amount_kzt === null ? "" : money(tender.amount_kzt)}
                      </span>
                      <span className="col-start-2 sm:col-start-auto sm:text-right">
                        <StageTag stage={tender.stage} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>
      )}
      {data && data.total > data.items.length && (
        <p className="mt-3 text-xs text-steel">
          Показаны первые {data.items.length} из {data.total}. Остальные — в списке лотов.
        </p>
      )}
    </div>
  );
}
