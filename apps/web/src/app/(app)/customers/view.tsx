"use client";

import { Download, Search } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import useSWR from "swr";

import { CustomerDrawer } from "@/components/customers/customer-drawer";
import { plainKey } from "@/components/dialogs/keys";
import { CHANNEL_NAMES } from "@/components/dialogs/labels";
import { useSession } from "@/components/shell/session";
import { Button, buttonVariants } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { Empty, FormError, LoadError, Loading, Page, PageHeader } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, money, plural, whenShort } from "@/lib/format";
import { useRecordParam } from "@/lib/record-param";
import { cn } from "@/lib/utils";

type Row = Schemas["CustomerRow"];
type Filters = { q: string; tag?: string };

const PAGE_SIZE = 30;

function readFilters(params: URLSearchParams): Filters {
  return {
    q: params.get("q")?.trim() ?? "",
    tag: params.get("tag")?.trim() || undefined,
  };
}

function toQuery(filters: Filters, id?: string | null): string {
  const params = new URLSearchParams();
  if (filters.q) params.set("q", filters.q);
  if (filters.tag) params.set("tag", filters.tag);
  if (id) params.set("id", id);
  return params.toString();
}

function LeadsSummary({ row }: { row: Row }) {
  if (row.leads_count === 0) return <span className="text-sm text-steel">нет заявок</span>;
  return (
    <span className="inline-flex items-baseline gap-2">
      <span className="font-semibold">{money(row.leads_total_kzt)}</span>
      <span className="text-xs text-steel">
        {count(row.leads_count)} {plural(row.leads_count, "заявка", "заявки", "заявок")}
      </span>
    </span>
  );
}

function CustomerTags({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <span className="flex flex-wrap gap-1">
      {tags.map((tag) => (
        <Chip key={tag} className="max-w-36">
          {tag}
        </Chip>
      ))}
    </span>
  );
}

function CustomersTable({
  rows,
  activeId,
  onOpen,
}: {
  rows: Row[];
  activeId: string | null;
  onOpen: (id: string, trigger: HTMLButtonElement) => void;
}) {
  const heading = "py-2.5 pr-3 font-normal";
  return (
    <div className="relative overflow-x-auto panel max-md:hidden">
      <table className="w-full text-sm">
        <caption className="sr-only">Покупатели</caption>
        <thead className="text-left text-steel">
          <tr className="border-b border-line">
            <th scope="col" className="py-2.5 pr-3 pl-4 font-normal">
              Покупатель
            </th>
            <th scope="col" className={heading}>
              Телефон
            </th>
            <th scope="col" className={heading}>
              Канал
            </th>
            <th scope="col" className={heading}>
              Метки
            </th>
            <th scope="col" className={cn(heading, "text-right")}>
              Заявки
            </th>
            <th scope="col" className="py-2.5 pr-4 text-right font-normal">
              Писал
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.id}
              className={cn(
                "cursor-pointer border-b border-line last:border-b-0 hover:bg-mist",
                row.id === activeId && "bg-sky-soft hover:bg-sky-soft",
              )}
              onClick={(event) => {
                if ((event.target as HTMLElement).closest("a, button")) return;
                const button = event.currentTarget.querySelector("button");
                if (button) onOpen(row.id, button);
              }}
            >
              <th scope="row" className="py-1 pr-3 pl-4 text-left font-semibold">
                <button
                  type="button"
                  onClick={(event) => onOpen(row.id, event.currentTarget)}
                  className="min-h-10 text-left break-words underline-offset-2 hover:underline"
                >
                  {row.name || "Без имени"}
                </button>
              </th>
              <td className="py-1 pr-3 whitespace-nowrap tnum">
                {row.phone && (
                  <a href={`tel:${row.phone}`} className="underline-offset-2 hover:underline">
                    {row.phone}
                  </a>
                )}
              </td>
              <td className="py-1 pr-3 whitespace-nowrap text-steel">
                {CHANNEL_NAMES[row.channel] ?? row.channel}
              </td>
              <td className="max-w-56 py-1 pr-3">
                <CustomerTags tags={row.tags} />
              </td>
              <td className="py-1 pr-3 text-right whitespace-nowrap tnum">
                <LeadsSummary row={row} />
              </td>
              <td className="py-1 pr-4 text-right whitespace-nowrap text-steel tnum">
                {whenShort(row.last_message_at)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CustomerCards({
  rows,
  onOpen,
}: {
  rows: Row[];
  onOpen: (id: string, trigger: HTMLButtonElement) => void;
}) {
  return (
    <ul className="divide-y divide-line overflow-hidden rounded-[20px] bg-paper md:hidden">
      {rows.map((row) => (
        <li key={row.id} className="px-4 py-3">
          <div className="flex items-start justify-between gap-3">
            <button
              type="button"
              onClick={(event) => onOpen(row.id, event.currentTarget)}
              className="min-h-11 flex-1 text-left font-semibold break-words underline-offset-2 hover:underline"
            >
              {row.name || "Без имени"}
            </button>
            <span className="shrink-0 pt-3 tnum">
              <LeadsSummary row={row} />
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-steel">
            <span>{CHANNEL_NAMES[row.channel] ?? row.channel}</span>
            <span className="tnum">{whenShort(row.last_message_at)}</span>
            {row.phone && (
              <a href={`tel:${row.phone}`} className="text-ink tnum underline underline-offset-2">
                {row.phone}
              </a>
            )}
          </div>
          {row.tags.length > 0 && (
            <div className="mt-2.5">
              <CustomerTags tags={row.tags} />
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function CustomersList({
  data,
  filters,
  filtered,
  onReset,
  activeId,
  onOpen,
}: {
  data: Schemas["CustomerList"];
  filters: Filters;
  filtered: boolean;
  activeId: string | null;
  onReset: () => void;
  onOpen: (id: string, trigger: HTMLButtonElement) => void;
}) {
  const [more, setMore] = useState<Row[]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const seen = new Set(data.items.map((item) => item.id));
  const rows = [...data.items, ...more.filter((item) => !seen.has(item.id))];

  async function loadMore() {
    setLoadingMore(true);
    setLoadError(null);
    try {
      const page = await unwrap(
        api.GET("/customers", {
          params: {
            query: {
              q: filters.q || undefined,
              tag: filters.tag,
              limit: PAGE_SIZE,
              offset: rows.length,
            },
          },
        }),
      );
      setMore([...more, ...page.items]);
    } catch (failure) {
      setLoadError(failure);
    } finally {
      setLoadingMore(false);
    }
  }

  if (rows.length === 0) {
    return (
      <Empty
        title={filtered ? "Таких покупателей нет" : "Покупателей пока нет"}
        action={
          filtered ? (
            <Button variant="secondary" onClick={onReset}>
              Сбросить фильтры
            </Button>
          ) : undefined
        }
      >
        {filtered
          ? "Попробуйте другое имя, телефон или снимите фильтр по метке."
          : "Когда кто-нибудь напишет боту в канале или на сайте, контакт появится здесь."}
      </Empty>
    );
  }

  return (
    <>
      <CustomersTable rows={rows} activeId={activeId} onOpen={onOpen} />
      <CustomerCards rows={rows} onOpen={onOpen} />
      <FormError error={loadError} />
      {rows.length < data.total && (
        <Button
          variant="secondary"
          className="mt-4"
          loading={loadingMore}
          onClick={() => void loadMore()}
        >
          Показать ещё
        </Button>
      )}
    </>
  );
}

export function CustomersView() {
  const router = useRouter();
  const params = useSearchParams();
  const { isOwner } = useSession();
  const filters = readFilters(params);
  const query = toQuery(filters);
  const [input, setInput] = useState(filters.q);
  const record = useRecordParam();
  const activeId = record.id;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastTrigger = useRef<HTMLButtonElement | null>(null);

  const searchField = useRef<HTMLInputElement>(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (plainKey(event) !== "/") return;
      event.preventDefault();
      searchField.current?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const { data, error, isLoading, mutate } = useSWR(
    `/customers?${query}`,
    () =>
      unwrap(
        api.GET("/customers", {
          params: { query: { q: filters.q || undefined, tag: filters.tag, limit: PAGE_SIZE } },
        }),
      ),
    { keepPreviousData: true },
  );
  const { data: tags } = useSWR("/conversations/tags", () =>
    unwrap(api.GET("/conversations/tags")),
  );

  function go(next: Filters, replace = false) {
    const target = toQuery(next, activeId);
    const href = target ? `/customers?${target}` : "/customers";
    if (replace) router.replace(href);
    else router.push(href);
  }

  function search(value: string) {
    setInput(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => go({ ...filters, q: value.trim() }, true), 300);
  }

  function openCustomer(id: string, trigger: HTMLButtonElement) {
    lastTrigger.current = trigger;
    if (id !== activeId) record.open(id);
  }

  function closeCustomer() {
    record.close();
    lastTrigger.current?.focus();
    lastTrigger.current = null;
  }

  const total = data?.total ?? 0;

  return (
    <Page className="max-w-[100rem]">
      <PageHeader
        title="Покупатели"
        actions={
          isOwner && (
            <a
              href={`/api/customers/export${query ? `?${query}` : ""}`}
              download
              className={buttonVariants({ variant: "secondary" })}
            >
              <Download aria-hidden />
              Скачать CSV
            </a>
          )
        }
      >
        {data && total > 0
          ? `В базе ${count(total)} ${plural(total, "покупатель", "покупателя", "покупателей")}. Контакты, метки и история заказов.`
          : "Все, кто писал магазину в мессенджерах или на сайте."}
      </PageHeader>

      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-center">
        <div className="relative w-full max-w-sm shrink-0">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-steel"
            aria-hidden
          />
          <label htmlFor="customer-search" className="sr-only">
            Поиск по имени или телефону
          </label>
          <input
            id="customer-search"
            ref={searchField}
            type="search"
            value={input}
            maxLength={100}
            onChange={(event) => search(event.target.value)}
            placeholder="Имя или телефон"
            className="min-h-11 w-full rounded-md border border-control bg-paper pr-3 pl-9 text-base text-ink hover:border-ink focus-visible:border-sky-deep sm:min-h-10"
          />
        </div>

        {tags && tags.length > 0 && (
          <div role="group" aria-label="Фильтр по метке" className="flex flex-wrap gap-1.5">
            <button
              type="button"
              aria-pressed={!filters.tag}
              onClick={() => go({ ...filters, tag: undefined })}
              className={cn(
                "flex min-h-9 items-center rounded-full px-3 text-xs",
                !filters.tag ? "bg-ink text-paper" : "bg-haze text-ink hover:bg-line",
              )}
            >
              Все
            </button>
            {tags.slice(0, 12).map((item) => {
              const active = item.tag === filters.tag;
              return (
                <button
                  key={item.tag}
                  type="button"
                  aria-pressed={active}
                  onClick={() => go({ ...filters, tag: active ? undefined : item.tag })}
                  className={cn(
                    "flex min-h-9 max-w-full items-center gap-1 rounded-full px-3 text-xs",
                    active ? "bg-ink text-paper" : "bg-haze text-ink hover:bg-line",
                  )}
                >
                  <span className="truncate">{item.tag}</span>
                  <span className={cn("tnum", active ? "text-haze" : "text-steel")}>
                    {item.count}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {isLoading && !data && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && (
        <CustomersList
          key={query}
          data={data}
          filters={filters}
          filtered={query !== ""}
          activeId={activeId}
          onReset={() => {
            setInput("");
            go({ q: "" });
          }}
          onOpen={openCustomer}
        />
      )}

      {activeId && <CustomerDrawer key={activeId} customerId={activeId} onClose={closeCustomer} />}
    </Page>
  );
}
