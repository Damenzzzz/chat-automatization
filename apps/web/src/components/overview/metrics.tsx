import type { Schemas } from "@/lib/api/client";
import { count, money, plural } from "@/lib/format";

function Change({ value }: { value: number | null | undefined }) {
  if (value === null || value === undefined) return <>нет данных за прошлый период</>;
  const rounded = Math.round(Math.abs(value));
  if (rounded === 0) return <>как в прошлый период</>;
  return (
    <>
      на {rounded}% {value > 0 ? "больше" : "меньше"}, чем в прошлый период
    </>
  );
}

function Figure({ label, value, note }: { label: string; value: string; note: React.ReactNode }) {
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 py-3 first:pt-0 last:pb-0">
      <dt className="text-sm text-steel">{label}</dt>
      <dd className="contents">
        <span className="display text-right text-2xl">{value}</span>
        <span className="col-span-2 mt-0.5 text-xs text-steel">{note}</span>
      </dd>
    </div>
  );
}

export function Metrics({ data, days }: { data: Schemas["OverviewOut"]; days: number }) {
  const { current, change_percent: change } = data;
  const share = current.bot_resolved_share;
  const helpful = current.helpful_share;
  const perLead = current.leads > 0 ? Math.round(current.spent_kzt / current.leads) : null;
  const spentShare =
    current.leads_total_kzt > 0 ? (current.spent_kzt / current.leads_total_kzt) * 100 : null;
  return (
    <section
      aria-label="Главное за период"
      className="mb-4 grid gap-x-10 gap-y-6 panel p-5 sm:p-7 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]"
    >
      <dl className="min-w-0">
        <dt className="text-steel">Заявки за {days} дней</dt>
        <dd>
          <span className="display mt-1 block text-[3.25rem] leading-none font-extrabold break-words sm:text-[4.5rem]">
            {money(current.leads_total_kzt)}
          </span>
          <span className="mt-3 block text-sm text-steel">
            {count(current.leads)} {plural(current.leads, "заявка", "заявки", "заявок")},{" "}
            <Change value={change.leads_total_kzt} />
          </span>
        </dd>
      </dl>
      <dl className="flex min-w-0 flex-col divide-y divide-line lg:border-l lg:border-line lg:pl-10">
        <Figure
          label="Бот справился сам"
          value={
            share === null || share === undefined ? "нет данных" : `${Math.round(share * 100)}%`
          }
          note={`${count(current.bot_resolved)} из ${count(current.dialogs)} ${plural(current.dialogs, "диалога", "диалогов", "диалогов")}`}
        />
        <Figure
          label="Расход на бота"
          value={money(current.spent_kzt)}
          note={
            spentShare === null
              ? "за ответы покупателям"
              : `${spentShare < 1 ? spentShare.toFixed(1).replace(".", ",") : Math.round(spentShare)}% от суммы заявок`
          }
        />
        <Figure
          label="Цена одной заявки"
          value={perLead === null ? "нет заявок" : money(perLead)}
          note="расход, делённый на заявки"
        />
        {helpful !== null && helpful !== undefined && (
          <Figure
            label="Покупатели: бот помог"
            value={`${Math.round(helpful * 100)}%`}
            note={`${count(current.helpful)} из ${count(current.ratings)} ${plural(current.ratings, "оценки", "оценок", "оценок")} в чате на сайте`}
          />
        )}
      </dl>
    </section>
  );
}
