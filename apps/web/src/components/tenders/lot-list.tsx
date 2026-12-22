"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import type { Schemas } from "@/lib/api/client";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { PORTALS, STAGES, deadlineDate, timeLeft, type Stage } from "./tender-math";

type Row = Schemas["TenderRow"];

export function useNow(step = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), step);
    return () => clearInterval(timer);
  }, [step]);
  return now;
}

const ACTIVE: Stage[] = ["preparing", "submitted"];
const CLOSED: Stage[] = ["lost", "skipped"];

export function StageTag({ stage, className }: { stage: string; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex rounded-sm px-1.5 py-0.5 text-xs whitespace-nowrap",
        ACTIVE.includes(stage as Stage) && "bg-sky-soft text-ink",
        stage === "won" && "bg-ink text-paper",
        CLOSED.includes(stage as Stage) && "text-steel ring-1 ring-line",
        (stage === "new" || stage === "watching") && "bg-haze text-ink",
        className,
      )}
    >
      {STAGES[stage as Stage] ?? stage}
    </span>
  );
}

/** Срок крупно: столбец списка, доска и очередь «Сегодня». */
export function DeadlineFigure({
  value,
  now,
  size = "lg",
  className,
}: {
  value: string | null;
  now: number;
  size?: "lg" | "sm";
  className?: string;
}) {
  const left = timeLeft(value, now);
  if (!value || !left) return <span className="text-sm text-steel">Срок не указан</span>;
  return (
    <span className={cn("flex min-w-0 flex-col", className)}>
      {left.over ? (
        <span className="text-sm whitespace-nowrap text-steel">Приём закончился</span>
      ) : (
        <span className={cn("flex items-baseline gap-1", left.urgent ? "text-ink" : "text-steel")}>
          <span
            className={cn(
              "display leading-none font-extrabold tnum",
              size === "lg" ? "text-[2rem]" : "text-xl",
              !left.urgent && "font-bold",
            )}
          >
            {left.value}
          </span>
          <span className="text-sm">{left.unit}</span>
          <span className="sr-only"> до конца приёма</span>
        </span>
      )}
      <span className="mt-1 text-xs whitespace-nowrap text-steel tnum">
        до {deadlineDate(value)}
      </span>
    </span>
  );
}

function urgentOf(tender: Row, now: number): boolean {
  const left = timeLeft(tender.deadline_at, now);
  return Boolean(left?.urgent) && !CLOSED.includes(tender.stage as Stage) && tender.stage !== "won";
}

export function LotRow({ tender, now }: { tender: Row; now: number }) {
  const urgent = urgentOf(tender, now);
  const over =
    tender.our_price_kzt !== null &&
    tender.amount_kzt !== null &&
    tender.our_price_kzt > tender.amount_kzt;
  const meta = [tender.customer_name, PORTALS[tender.portal] ?? tender.portal]
    .filter(Boolean)
    .join(", ");
  return (
    <li>
      <Link
        href={`/tenders?id=${tender.id}`}
        className={cn(
          "grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-2 border-l-4 py-4 pr-4 pl-3 hover:bg-mist sm:grid-cols-[8rem_minmax(0,1fr)_10rem_8.5rem] sm:items-start sm:pr-5 sm:pl-4",
          urgent ? "border-sun bg-sun-soft/40" : "border-transparent",
        )}
      >
        <span className="min-w-0">
          <DeadlineFigure value={tender.deadline_at} now={now} />
        </span>
        <span className="col-span-2 row-start-2 min-w-0 sm:col-span-1 sm:row-start-auto">
          <span className="block font-semibold wrap-anywhere text-ink">{tender.title}</span>
          {meta && <span className="mt-0.5 block text-sm wrap-anywhere text-steel">{meta}</span>}
        </span>
        <span className="col-start-2 row-start-1 flex flex-col items-end text-right sm:col-start-auto sm:row-start-auto">
          {tender.amount_kzt === null ? (
            <span className="text-sm text-steel">Сумма не указана</span>
          ) : (
            <span className="display text-xl whitespace-nowrap tnum">
              {money(tender.amount_kzt)}
            </span>
          )}
          {tender.our_price_kzt !== null && (
            <span
              className={cn(
                "mt-1 text-xs whitespace-nowrap tnum",
                over ? "font-semibold text-alert" : "text-steel",
              )}
            >
              {over ? "наша цена выше суммы" : `наша ${money(tender.our_price_kzt)}`}
            </span>
          )}
        </span>
        <span className="col-span-2 sm:col-span-1 sm:text-right">
          <StageTag stage={tender.stage} />
        </span>
      </Link>
    </li>
  );
}

export function LotHead() {
  return (
    <div
      aria-hidden
      className="hidden grid-cols-[8rem_minmax(0,1fr)_10rem_8.5rem] gap-x-4 border-b border-line py-2.5 pr-5 pl-5 text-xs text-steel sm:grid"
    >
      <span>Осталось</span>
      <span>Лот и заказчик</span>
      <span className="text-right">Сумма лота</span>
      <span className="text-right">Этап</span>
    </div>
  );
}
