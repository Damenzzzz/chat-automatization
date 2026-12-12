"use client";

import useSWRInfinite from "swr/infinite";

import { Button } from "@/components/ui/button";
import { Empty, LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { money } from "@/lib/format";

type LedgerPage = Schemas["LedgerPageOut"];

const labels: Record<Schemas["LedgerItemOut"]["type"], string> = {
  topup: "Пополнение",
  charge: "Ответ бота",
  refund: "Возврат",
};

const operationDate = new Intl.DateTimeFormat("ru-RU", {
  dateStyle: "medium",
  timeStyle: "short",
});

export function LedgerHistory({ tenantId }: { tenantId: string }) {
  const { data, error, isLoading, isValidating, size, setSize, mutate } = useSWRInfinite(
    (index, previous: LedgerPage | null) => {
      if (index > 0 && !previous?.next_before) return null;
      return ["/billing/ledger", tenantId, previous?.next_before] as const;
    },
    ([, , before]) => unwrap(api.GET("/billing/ledger", { params: { query: { before } } })),
    { revalidateFirstPage: false },
  );
  const items = data?.flatMap((page) => page.items) ?? [];
  const hasMore = Boolean(data?.at(-1)?.next_before);

  return (
    <>
      {isLoading && <Loading label="Загружаем операции" />}
      {error && <LoadError error={error} retry={() => void mutate()} />}
      {data && items.length === 0 && <Empty title="Операций пока нет" />}
      <ul className="divide-y divide-line">
        {items.map((item, index) => (
          <li
            key={index}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 py-3 text-sm"
          >
            <div>
              <p className="font-medium">{labels[item.type]}</p>
              <time dateTime={item.created_at} className="text-xs text-steel tnum">
                {operationDate.format(new Date(item.created_at))}
              </time>
              {item.invoice_no && (
                <p className="mt-1 text-xs wrap-anywhere text-steel">Счёт {item.invoice_no}</p>
              )}
            </div>
            <p className="font-medium whitespace-nowrap tnum">
              {item.amount_kzt > 0 && "+"}
              {money(item.amount_kzt)}
            </p>
          </li>
        ))}
      </ul>
      {hasMore && !error && (
        <Button
          variant="secondary"
          className="mt-3"
          loading={isValidating && (data?.length ?? 0) < size}
          onClick={() => void setSize(size + 1)}
        >
          Показать ещё
        </Button>
      )}
    </>
  );
}
