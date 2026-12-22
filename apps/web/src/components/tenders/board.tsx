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

import { Deadline } from "./tender-card";
import { STAGE_KEYS, STAGES, type Stage } from "./tender-math";

type Row = Schemas["TenderRow"];

function BoardCard({
  tender,
  busy,
  onMove,
}: {
  tender: Row;
  busy: boolean;
  onMove: (stage: Stage) => void;
}) {
  return (
    <li className="rounded-md border border-line bg-paper p-3">
      <Link
        href={`/tenders?id=${tender.id}`}
        className="block font-medium wrap-anywhere text-ink underline-offset-2 hover:underline"
      >
        {tender.title}
      </Link>
      {tender.customer_name && (
        <p className="mt-0.5 text-xs wrap-anywhere text-steel">{tender.customer_name}</p>
      )}
      <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span className="tnum">{money(tender.our_price_kzt ?? tender.amount_kzt)}</span>
        <Deadline value={tender.deadline_at} className="text-xs whitespace-normal" />
      </p>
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
  if (error) return <LoadError error={error} retry={() => void mutate()} />;
  if (!data) return null;

  return (
    <>
      <FormError error={moveError} />
      <div className="grid gap-3 md:grid-cols-3 xl:grid-cols-6">
        {data.map((column) => (
          <section
            key={column.stage}
            aria-label={STAGES[column.stage as Stage] ?? column.stage}
            className="min-w-0 rounded-lg bg-mist p-2"
          >
            <h3 className="flex items-baseline justify-between gap-2 px-1 pb-2 text-sm font-semibold">
              {STAGES[column.stage as Stage] ?? column.stage}
              <span className="text-xs font-normal text-steel tnum">{column.total}</span>
            </h3>
            {column.items.length === 0 ? (
              <p className="px-1 pb-2 text-xs text-steel">Пусто</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {column.items.map((tender) => (
                  <BoardCard
                    key={tender.id}
                    tender={tender}
                    busy={moving === tender.id}
                    onMove={(stage) => void move(tender.id, stage)}
                  />
                ))}
              </ul>
            )}
            {column.total > column.items.length && (
              <Link
                href={`/tenders?stage=${column.stage}`}
                className="mt-2 flex min-h-11 items-center px-1 text-xs text-sky-deep underline-offset-2 hover:underline sm:min-h-9"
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
