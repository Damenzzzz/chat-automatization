"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { Empty, FormError, LoadError, Loading, Section } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { downloadFile } from "./files";

const PERIODS = [
  ["30", "За 30 дней"],
  ["90", "За 3 месяца"],
  ["365", "За год"],
  ["", "За всё время"],
] as const;

function Row({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 py-3 first:pt-0 last:pb-0">
      <dt className="text-sm text-steel">{label}</dt>
      <dd className="display text-right text-2xl tnum">{value}</dd>
      {note && <dd className="col-span-2 mt-0.5 text-xs text-steel">{note}</dd>}
    </div>
  );
}

export function TenderResults() {
  const [period, setPeriod] = useState<string>("90");
  const days = period ? Number(period) : undefined;
  const { data, error, isLoading, mutate } = useSWR(`/tenders/summary?days=${period}`, () =>
    unwrap(api.GET("/tenders/summary", { params: { query: { days } } })),
  );
  const [busy, setBusy] = useState(false);
  const topReason = Math.max(1, ...(data?.reasons ?? []).map((item) => item.count));
  const [exportError, setExportError] = useState<unknown>(null);

  async function exportXlsx() {
    setBusy(true);
    setExportError(null);
    try {
      await downloadFile("/tenders/export", "tenders.xlsx");
    } catch (failure) {
      setExportError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div role="group" aria-label="Период" className="flex flex-wrap gap-1">
          {PERIODS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={period === value}
              onClick={() => setPeriod(value)}
              className={cn(
                "min-h-11 rounded-md px-3 text-sm sm:min-h-9",
                period === value ? "bg-ink text-paper" : "hover:bg-haze",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <Button variant="secondary" loading={busy} onClick={() => void exportXlsx()}>
          <Download aria-hidden />
          Скачать Excel
        </Button>
      </div>
      <FormError error={exportError} />
      {isLoading && !data && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && data.decided === 0 && (
        <div className="panel p-5 sm:p-7">
          <Empty title="Итогов пока нет">
            Когда лот закончится, переведите его в «Выиграли» или «Не выиграли» и запишите сумму или
            причину. Сейчас в работе: готовите {count(data.preparing)}, заявок подано{" "}
            {count(data.submitted)}.
          </Empty>
        </div>
      )}
      {data && data.decided > 0 && (
        <>
          <section
            aria-label="Итоги за период"
            className="mb-4 grid gap-x-10 gap-y-6 panel p-5 sm:p-7 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]"
          >
            <dl className="min-w-0">
              <dt className="text-steel">Выиграли на сумму</dt>
              <dd>
                <span className="display mt-1 block text-[2.75rem] leading-none font-extrabold break-words tnum sm:text-[4rem]">
                  {money(data.won_amount_kzt)}
                </span>
                <span className="mt-3 block text-sm text-steel">
                  Сейчас в работе: готовите {count(data.preparing)}, заявок подано{" "}
                  {count(data.submitted)}.
                </span>
              </dd>
            </dl>
            <dl className="flex min-w-0 flex-col divide-y divide-line lg:border-l lg:border-line lg:pl-10">
              <Row label="Выиграли" value={count(data.won)} />
              <Row label="Не выиграли" value={count(data.lost)} />
              <Row
                label="Доля побед"
                value={data.win_rate === null ? "—" : `${data.win_rate.replace(".", ",")} %`}
                note={data.decided > 0 ? `из ${count(data.decided)} с итогом` : undefined}
              />
            </dl>
          </section>
          {data.reasons.length > 0 && (
            <Section title="Почему не выиграли">
              <ol className="flex flex-col gap-3">
                {data.reasons.map((item) => (
                  <li key={item.reason}>
                    <div className="flex items-baseline justify-between gap-4 text-sm">
                      <span className="min-w-0 wrap-anywhere">{item.reason}</span>
                      <span className="text-steel tnum">{count(item.count)}</span>
                    </div>
                    <div aria-hidden className="mt-1 h-1 rounded-sm bg-haze">
                      <div
                        className="h-full rounded-sm bg-sun"
                        style={{ width: `${(item.count / topReason) * 100}%` }}
                      />
                    </div>
                  </li>
                ))}
              </ol>
            </Section>
          )}
        </>
      )}
    </>
  );
}
