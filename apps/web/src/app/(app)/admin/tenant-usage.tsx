"use client";

import useSWR from "swr";

import { Empty, LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, money } from "@/lib/format";

const DAYS = 30;
const date = new Intl.DateTimeFormat("ru-RU", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function UsageDate({ value }: { value: string }) {
  return <time dateTime={value}>{date.format(new Date(value))}</time>;
}

function percent(value: string | null) {
  return value === null ? "—" : `${value.replace(".", ",")} %`;
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-steel">{label}</dt>
      <dd className="mt-1 text-lg font-semibold wrap-anywhere tnum">{value}</dd>
    </div>
  );
}

function UsageDays({ items }: { items: Schemas["UsageDay"][] }) {
  return (
    <table className="mt-5 w-full table-fixed text-sm">
      <caption className="sr-only">Расход и списания по дням</caption>
      <thead className="border-b border-line text-xs text-steel">
        <tr>
          <th scope="col" className="w-1/5 pb-2 text-left font-medium">
            Дата
          </th>
          <th scope="col" className="w-1/4 pb-2 text-right font-medium">
            Оплачено
          </th>
          <th scope="col" className="pb-2 text-right font-medium">
            Списано
          </th>
          <th scope="col" className="pb-2 text-right font-medium">
            Расход, $
          </th>
        </tr>
      </thead>
      <tbody className="divide-y divide-line tnum">
        {items.map((item) => (
          <tr key={item.day}>
            <th scope="row" className="py-2 text-left font-medium">
              <UsageDate value={item.day} />
            </th>
            <td className="py-2 pl-2 text-right wrap-anywhere">{count(item.paid_replies)}</td>
            <td className="py-2 pl-2 text-right wrap-anywhere">{money(item.charged_kzt)}</td>
            <td className="py-2 pl-2 text-right wrap-anywhere">
              {item.cost_usd.replace(".", ",")}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function TenantUsage({ tenantId }: { tenantId: string }) {
  const { data, error, mutate } = useSWR(`/admin/tenants/${tenantId}/usage?days=${DAYS}`, () =>
    unwrap(
      api.GET("/admin/tenants/{tenant_id}/usage", {
        params: { path: { tenant_id: tenantId }, query: { days: DAYS } },
      }),
    ),
  );

  if (error && !data) return <LoadError error={error} retry={() => void mutate()} />;
  if (!data) return <Loading label="Загружаем расход и маржу" />;
  if (!data.items.length) return <Empty title="За последние 30 дней ответов и списаний нет" />;

  const { total } = data;
  return (
    <div>
      <p className="mb-3 text-sm text-steel">
        <UsageDate value={data.date_from} /> — <UsageDate value={data.date_to} />
      </p>
      <dl className="grid grid-cols-2 gap-3 rounded-xl bg-sky-soft p-3">
        <Metric label="Маржа" value={money(total.margin_kzt)} />
        <Metric label="Доля маржи" value={percent(total.margin_pct)} />
      </dl>
      <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-4">
        <Metric label="Списано" value={money(total.charged_kzt)} />
        <Metric label="Себестоимость" value={money(total.cost_kzt)} />
        <Metric
          label="Средняя цена ответа"
          value={total.average_reply_kzt === null ? "—" : money(total.average_reply_kzt)}
        />
        <Metric label="Ответы без списания" value={percent(total.uncharged_pct)} />
      </dl>
      <UsageDays items={data.items} />
    </div>
  );
}
