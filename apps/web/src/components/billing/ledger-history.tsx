"use client";

import useSWRInfinite from "swr/infinite";

import { Button } from "@/components/ui/button";
import { Empty, LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, money, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

import { dayTitle, groupLedgerByDay } from "./ledger-days";

type LedgerItem = Schemas["LedgerItemOut"] &
  Partial<Pick<Schemas["AdminLedgerItemOut"], "id" | "provider" | "comment">>;
type LedgerPage = { items: LedgerItem[]; next_before: Schemas["LedgerPageOut"]["next_before"] };

const labels: Record<Schemas["LedgerItemOut"]["type"], string> = {
  topup: "Пополнение",
  charge: "Ответ бота",
  refund: "Возврат",
};

const providers: Record<string, string> = {
  invoice: "Банковский перевод",
  kaspi: "Kaspi",
  freedompay: "Freedom Pay",
};

const operationTime = new Intl.DateTimeFormat("ru-RU", {
  timeStyle: "short",
  timeZone: "Asia/Almaty",
});

export function LedgerHistory({ tenantId, admin = false }: { tenantId: string; admin?: boolean }) {
  const { data, error, isLoading, isValidating, size, setSize, mutate } = useSWRInfinite(
    (index, previous: LedgerPage | null) => {
      if (index > 0 && !previous?.next_before) return null;
      const path = admin ? "/admin/tenants/{tenant_id}/ledger" : "/billing/ledger";
      return [path, tenantId, previous?.next_before] as const;
    },
    ([path, id, before]): Promise<LedgerPage> =>
      path === "/admin/tenants/{tenant_id}/ledger"
        ? unwrap(api.GET(path, { params: { path: { tenant_id: id }, query: { before } } }))
        : unwrap(api.GET(path, { params: { query: { before } } })),
  );
  const items = data?.flatMap((page) => page.items) ?? [];
  const hasMore = Boolean(data?.at(-1)?.next_before);

  const days = groupLedgerByDay(items);

  return (
    <>
      {isLoading && <Loading label="Загружаем операции" />}
      {error && <LoadError error={error} retry={() => void mutate()} />}
      {data && items.length === 0 && (
        <Empty title="Операций пока нет">
          Здесь появятся пополнения и расход на ответы бота по дням.
        </Empty>
      )}
      <div className="divide-y divide-line border-y border-line">
        {days.map((day) => (
          <section
            key={day.key}
            aria-label={dayTitle(day.key)}
            className="grid gap-x-6 py-1 sm:grid-cols-[8.5rem_minmax(0,1fr)]"
          >
            <h3 className="pt-2.5 font-sans text-sm font-semibold tracking-normal text-ink">
              {dayTitle(day.key)}
            </h3>
            <ul className="divide-y divide-line">
              {day.charges && (
                <li className="flex items-baseline justify-between gap-3 py-2.5 text-sm">
                  <p className="text-steel tnum">
                    {count(day.charges.count)}{" "}
                    {plural(day.charges.count, "ответ бота", "ответа бота", "ответов бота")}
                  </p>
                  <p className="font-medium whitespace-nowrap tnum">{money(day.charges.total)}</p>
                </li>
              )}
              {day.items.map((item, index) => (
                <li
                  key={item.id ?? `${day.key}-${index}`}
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 py-2.5 text-sm"
                >
                  <div>
                    <p>
                      <span className="font-medium">{labels[item.type]}</span>{" "}
                      <time dateTime={item.created_at} className="text-steel tnum">
                        {operationTime.format(new Date(item.created_at))}
                      </time>
                    </p>
                    {item.invoice_no && (
                      <p className="mt-0.5 text-xs wrap-anywhere text-steel">
                        Счёт {item.invoice_no}
                      </p>
                    )}
                    {item.provider && (
                      <p className="mt-0.5 text-xs wrap-anywhere text-steel">
                        {providers[item.provider] ?? item.provider}
                      </p>
                    )}
                    {item.comment && (
                      <p className="mt-0.5 text-xs wrap-anywhere whitespace-pre-wrap text-steel">
                        {item.comment}
                      </p>
                    )}
                  </div>
                  <p
                    className={cn(
                      "font-semibold whitespace-nowrap tnum",
                      item.amount_kzt > 0 && "text-sky-deep",
                    )}
                  >
                    {item.amount_kzt > 0 && "+"}
                    {money(item.amount_kzt)}
                  </p>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
      {hasMore && !error && (
        <Button
          variant="secondary"
          className="mt-4"
          loading={isValidating && (data?.length ?? 0) < size}
          onClick={() => void setSize(size + 1)}
        >
          Показать ещё
        </Button>
      )}
    </>
  );
}
