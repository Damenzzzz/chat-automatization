"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR, { useSWRConfig } from "swr";

import { FormError, LoadError, Loading } from "@/components/ui/page";
import { control } from "@/components/ui/field";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { DeadlineFigure, useNow } from "./lot-list";
import { STAGE_KEYS, STAGES, timeLeft, type Stage } from "./tender-math";

type Row = Schemas["TenderRow"];

function BoardCard({
  tender,
  now,
  busy,
  onMove,
}: {
  tender: Row;
  now: number;
  busy: boolean;
  onMove: (stage: Stage) => void;
}) {
  const left = timeLeft(tender.deadline_at, now);
  return (
    <li
      className={cn(
        "border-l-4 py-3 pr-3 pl-2",
        left?.urgent ? "border-sun bg-sun-soft/40" : "border-transparent",
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <DeadlineFigure value={tender.deadline_at} now={now} size="sm" />
        {tender.our_price_kzt === null && tender.amount_kzt === null ? (
          <span className="text-xs text-steel">Сумма не указана</span>
        ) : (
          <span className="display text-right text-base whitespace-nowrap tnum">
            {money(tender.our_price_kzt ?? tender.amount_kzt)}
          </span>
        )}
      </div>
      <Link
        href={`/tenders?id=${tender.id}`}
        className="mt-2 block text-sm font-semibold wrap-anywhere text-ink underline-offset-2 hover:underline"
      >
        {tender.title}
      </Link>
      {tender.customer_name && (
        <p className="mt-0.5 line-clamp-2 text-xs wrap-anywhere text-steel">
          {tender.customer_name}
        </p>
      )}
      <label className="mt-2 block">
        <span className="sr-only">Этап лота «{tender.title}»</span>
        <select
          value={tender.stage}
          disabled={busy}
          onChange={(event) => onMove(event.target.value as Stage)}
          className={cn(control, "min-h-11 caret pr-9 text-sm sm:min-h-9")}
        >
          {STAGE_KEYS.map((stage) => (
            <option key={stage} value={stage}>
              {STAGES[stage]}
            </option>
          ))}
        </select>
      </label>
    </li>
  );
}

export function TenderBoard() {
  const { mutate: mutateAll } = useSWRConfig();
  const { data, error, isLoading, mutate } = useSWR("/tenders/board", () =>
    unwrap(api.GET("/tenders/board")),
  );
  const [moving, setMoving] = useState<string | null>(null);
  const now = useNow();
  const [moveError, setMoveError] = useState<unknown>(null);

  async function move(id: string, stage: Stage) {
    setMoving(id);
    setMoveError(null);
    try {
      await unwrap(
        api.PATCH("/tenders/{tender_id}", { params: { path: { tender_id: id } }, body: { stage } }),
      );
      await mutate();
      void mutateAll(
        (key) => typeof key === "string" && key.startsWith("/tenders") && key !== "/tenders/board",
      );
    } catch (failure) {
      setMoveError(failure);
    } finally {
      setMoving(null);
    }
  }

  if (isLoading) return <Loading />;
  if (error && !data) return <LoadError error={error} retry={() => void mutate()} />;
  if (!data) return null;

  return (
    <>
      <FormError error={moveError} />
      <p className="mb-3 text-sm text-steel">
        Лоты в работе по этапам. Этап меняется прямо в карточке.
      </p>
      <div
        className="relative -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-3 sm:-mx-8 sm:scroll-px-8 sm:px-8"
        tabIndex={0}
        aria-label="Доска этапов, листается вбок"
      >
        {data.map((column) => (
          <section
            key={column.stage}
            aria-label={STAGES[column.stage as Stage] ?? column.stage}
            className="flex w-[17rem] shrink-0 snap-start flex-col overflow-hidden panel"
          >
            <h3 className="flex items-baseline justify-between gap-2 border-b border-line px-4 py-3 text-base">
              {STAGES[column.stage as Stage] ?? column.stage}
              <span className="text-sm font-normal text-steel tnum">{column.total}</span>
            </h3>
            {column.items.length === 0 ? (
              <p className="px-4 py-4 text-sm text-steel">Пока пусто</p>
            ) : (
              <ul className="divide-y divide-line">
                {column.items.map((tender) => (
                  <BoardCard
                    key={tender.id}
                    tender={tender}
                    now={now}
                    busy={moving === tender.id}
                    onMove={(stage) => void move(tender.id, stage)}
                  />
                ))}
              </ul>
            )}
            {column.total > column.items.length && (
              <Link
                href={`/tenders?stage=${column.stage}`}
                className="mt-auto flex min-h-11 items-center border-t border-line px-4 text-sm text-sky-deep underline-offset-2 hover:underline sm:min-h-10"
              >
                Все {column.total} в списке
              </Link>
            )}
          </section>
        ))}
      </div>
    </>
  );
}
