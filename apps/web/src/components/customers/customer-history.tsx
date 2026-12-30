"use client";

import {
  BellRing,
  CalendarClock,
  Hand,
  Megaphone,
  MessageSquare,
  ShoppingBag,
  type LucideIcon,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";

import { LEAD_STATUS } from "@/components/dialogs/labels";
import { STATUS_LABELS, type Status } from "@/components/schedule/layout";
import { Button, buttonVariants } from "@/components/ui/button";
import { FormError, LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, fullDate, money, plural, shortDay } from "@/lib/format";

type Item = Schemas["TimelineItem"];
type Customer = Schemas["CustomerDetail"];

const PAGE = 20;

const ICONS: Record<Item["kind"], LucideIcon> = {
  dialog: MessageSquare,
  handoff: Hand,
  lead: ShoppingBag,
  visit: CalendarClock,
  campaign: Megaphone,
  followup: BellRing,
};

const DIALOG_STATUS: Record<string, string> = { open: "Открыт", closed: "Закрыт" };
const CAMPAIGN_STATUS: Record<string, string> = { sent: "Отправлено", failed: "Не ушло" };
const FOLLOWUP_STATUS: Record<string, string> = {
  pending: "Ждёт решения",
  sent: "Отправлено",
  rejected: "Отклонено",
  expired: "Не понадобилось",
  failed: "Не отправилось",
};

export function itemStatus(item: Pick<Item, "kind" | "status">): string | null {
  if (!item.status) return null;
  const labels: Record<Item["kind"], Record<string, string>> = {
    dialog: DIALOG_STATUS,
    handoff: {},
    lead: LEAD_STATUS,
    visit: STATUS_LABELS as Record<Status, string>,
    campaign: CAMPAIGN_STATUS,
    followup: FOLLOWUP_STATUS,
  };
  return labels[item.kind][item.status] ?? null;
}

function TimelineRow({ item }: { item: Item }) {
  const Icon = ICONS[item.kind];
  const status = itemStatus(item);
  return (
    <li>
      <Link href={item.href} className="flex min-h-11 gap-3 rounded-md px-2 py-2.5 hover:bg-mist">
        <Icon className="mt-0.5 size-4 shrink-0 text-steel" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-3">
            <span className="font-medium wrap-anywhere">{item.title}</span>
            {item.amount_kzt !== null && (
              <span className="shrink-0 font-semibold tnum">{money(item.amount_kzt)}</span>
            )}
          </span>
          <span className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-steel">
            <span className="tnum">{fullDate(item.at)}</span>
            {item.detail && <span className="wrap-anywhere">{item.detail}</span>}
            {status && <span>{status.toLowerCase()}</span>}
          </span>
        </span>
      </Link>
    </li>
  );
}

export function CustomerTimeline({ customerId }: { customerId: string }) {
  const key = `/customers/${customerId}/timeline`;
  const { data, error, isLoading, mutate } = useSWR(key, () =>
    unwrap(
      api.GET("/customers/{customer_id}/timeline", {
        params: { path: { customer_id: customerId }, query: { limit: PAGE } },
      }),
    ),
  );
  const [more, setMore] = useState<{ key: string; items: Item[]; next: string | null } | null>(
    null,
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);

  if (isLoading && !data) return <Loading label="Загружаем историю" />;
  if (error && !data) return <LoadError error={error} retry={() => void mutate()} />;
  if (!data) return null;
  if (data.items.length === 0) {
    return (
      <p className="text-steel">
        Пока пусто. Здесь появятся диалоги, заявки, визиты и рассылки этого покупателя.
      </p>
    );
  }

  const extra = more && more.key === data.next_before ? more : null;
  const seen = new Set(data.items.map((item) => item.id));
  const items = [...data.items, ...(extra?.items.filter((item) => !seen.has(item.id)) ?? [])];
  const next = extra ? extra.next : data.next_before;

  async function loadMore() {
    if (!next) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await unwrap(
        api.GET("/customers/{customer_id}/timeline", {
          params: { path: { customer_id: customerId }, query: { limit: PAGE, before: next } },
        }),
      );
      setMore({
        key: data?.next_before ?? "",
        items: [...(extra?.items ?? []), ...page.items],
        next: page.next_before,
      });
    } catch (failure) {
      setMoreError(failure);
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <>
      <ol className="-mx-2 flex flex-col">
        {items.map((item) => (
          <TimelineRow key={`${item.kind}-${item.id}`} item={item} />
        ))}
      </ol>
      <FormError error={moreError} />
      {next && (
        <Button
          variant="secondary"
          className="mt-2"
          loading={loadingMore}
          onClick={() => void loadMore()}
        >
          Показать раньше
        </Button>
      )}
    </>
  );
}

function Figure({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="min-w-0 rounded-md bg-canvas px-3 py-2.5">
      <p className="text-xs text-steel">{label}</p>
      <p className="mt-0.5 font-semibold wrap-anywhere tnum">{value}</p>
      {hint && <p className="text-xs wrap-anywhere text-steel">{hint}</p>}
    </div>
  );
}

export function CustomerSummary({
  customer,
  bookingEnabled,
}: {
  customer: Customer;
  bookingEnabled: boolean;
}) {
  const showVisits = bookingEnabled || !!customer.last_visit || !!customer.next_visit;
  const next = customer.next_visit;
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Figure
          label="Купил"
          value={customer.leads_total_kzt > 0 ? money(customer.leads_total_kzt) : "пока ничего"}
          hint={
            customer.leads_count > 0
              ? `${count(customer.leads_count)} ${plural(customer.leads_count, "заявка", "заявки", "заявок")}`
              : undefined
          }
        />
        {showVisits && (
          <Figure
            label="Последний визит"
            value={customer.last_visit ? shortDay(customer.last_visit.starts_at) : "не было"}
            hint={customer.last_visit?.service_name ?? undefined}
          />
        )}
        {showVisits && (
          <div className="col-span-2 sm:col-span-1">
            {next ? (
              <Link
                href={`/schedule?id=${next.id}`}
                className="block h-full rounded-md bg-sky-soft px-3 py-2.5 hover:bg-mist"
              >
                <span className="block text-xs text-steel">Ближайший визит</span>
                <span className="mt-0.5 block font-semibold tnum">{fullDate(next.starts_at)}</span>
                <span className="block text-xs wrap-anywhere text-steel">
                  {[next.service_name, next.staff_name].filter(Boolean).join(", ")}
                </span>
              </Link>
            ) : (
              <Figure label="Ближайший визит" value="не записан" />
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {customer.last_conversation_id && (
          <Link
            href={`/dialogs?id=${customer.last_conversation_id}`}
            className={buttonVariants({ variant: "primary" })}
          >
            <MessageSquare aria-hidden />
            Открыть диалог
          </Link>
        )}
        {bookingEnabled && (
          <Link
            href={`/schedule?customer=${customer.id}`}
            className={buttonVariants({ variant: "secondary" })}
          >
            <CalendarClock aria-hidden />
            Записать
          </Link>
        )}
      </div>
    </div>
  );
}
