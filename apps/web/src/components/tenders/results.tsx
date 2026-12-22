"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/ui/field";
import { Empty, FormError, LoadError, Loading, Section } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, money } from "@/lib/format";

import { downloadFile } from "./files";

const PERIODS = [
  ["30", "За 30 дней"],
  ["90", "За 3 месяца"],
  ["365", "За год"],
  ["", "За всё время"],
] as const;

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-md border border-line p-3">
      <dt className="text-xs text-steel">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tnum">{value}</dd>
      {hint && <dd className="mt-0.5 text-xs text-steel">{hint}</dd>}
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
    <Section
      title="Итоги"
      description="Сколько лотов выиграли и проиграли и что мешает чаще всего."
      actions={
        <Button variant="secondary" loading={busy} onClick={() => void exportXlsx()}>
          <Download aria-hidden />
          Скачать Excel
        </Button>
      }
    >
      <SelectField
        label="Период"
        className="mb-4 w-full sm:w-56"
        value={period}
        onChange={(event) => setPeriod(event.target.value)}
      >
        {PERIODS.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </SelectField>
      <FormError error={exportError} />
      {isLoading && !data && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="Выиграли" value={count(data.won)} />
            <Stat label="Не выиграли" value={count(data.lost)} />
            <Stat
              label="Доля побед"
              value={data.win_rate === null ? "—" : `${data.win_rate.replace(".", ",")} %`}
            />
            <Stat label="Сумма выигранного" value={money(data.won_amount_kzt)} />
          </dl>
          <p className="mt-3 text-sm text-steel">
            Сейчас в работе: готовите {count(data.preparing)}, заявок подано {count(data.submitted)}
            .
          </p>
          {data.decided === 0 ? (
            <Empty title="Итогов пока нет">
              Когда лот закончится, переведите его в «Выиграли» или «Не выиграли» и запишите сумму
              или причину.
            </Empty>
          ) : (
            data.reasons.length > 0 && (
              <div className="mt-5">
                <h3 className="text-sm font-semibold">Почему не выиграли</h3>
                <ul className="mt-2 divide-y divide-line">
                  {data.reasons.map((item) => (
                    <li key={item.reason} className="flex justify-between gap-4 py-2 text-sm">
                      <span className="min-w-0 wrap-anywhere">{item.reason}</span>
                      <span className="text-steel tnum">{count(item.count)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )
          )}
        </>
      )}
    </Section>
  );
}
