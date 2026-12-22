"use client";

import { Plus, Search } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import useSWR, { useSWRConfig } from "swr";

import { useSession } from "@/components/shell/session";
import { TenderBoard } from "@/components/tenders/board";
import { DeadlineCalendar } from "@/components/tenders/deadlines";
import { ManualForm } from "@/components/tenders/forms";
import { DocumentLibrary } from "@/components/tenders/library";
import { LotHead, LotRow, useNow } from "@/components/tenders/lot-list";
import { ProfileForm } from "@/components/tenders/profile-form";
import { TenderResults } from "@/components/tenders/results";
import { Searches } from "@/components/tenders/searches";
import { TenderCard } from "@/components/tenders/tender-card";
import { STAGE_KEYS, STAGES, isStage, type Stage } from "@/components/tenders/tender-math";
import { Button } from "@/components/ui/button";
import { control } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { Empty, FormError, LoadError, Loading, Page, PageHeader } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { plural } from "@/lib/format";
import { cn } from "@/lib/utils";

const PAGE = 30;

const VIEWS = {
  lots: "Лоты",
  board: "Доска",
  calendar: "Сроки",
  results: "Итоги",
  library: "Документы",
  profile: "Реквизиты",
} as const;

type View = keyof typeof VIEWS;

function readView(params: URLSearchParams): View {
  const value = params.get("view");
  return value && value in VIEWS ? (value as View) : "lots";
}

type Filters = { stage?: Stage; q: string; sort: "new" | "deadline" };

function readFilters(params: URLSearchParams): Filters {
  const stage = params.get("stage");
  return {
    stage: isStage(stage) ? stage : undefined,
    q: params.get("q")?.trim() ?? "",
    sort: params.get("sort") === "new" ? "new" : "deadline",
  };
}

function toQuery(filters: Filters): string {
  const params = new URLSearchParams();
  if (filters.stage) params.set("stage", filters.stage);
  if (filters.q) params.set("q", filters.q);
  if (filters.sort !== "deadline") params.set("sort", filters.sort);
  return params.toString();
}

function Pill({
  active,
  count,
  onClick,
  children,
}: {
  active: boolean;
  count?: number;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex min-h-11 shrink-0 items-center gap-1.5 rounded-md px-3 text-sm whitespace-nowrap sm:min-h-9",
        active ? "bg-ink text-paper" : "hover:bg-haze",
      )}
    >
      {children}
      {count !== undefined && count > 0 && (
        <span className={cn("text-xs tnum", active ? "text-haze" : "text-steel")}>{count}</span>
      )}
    </button>
  );
}

function TenderList({ filters, onReset }: { filters: Filters; onReset: () => void }) {
  const query = toQuery(filters);
  const apiQuery = {
    stage: filters.stage,
    q: filters.q || undefined,
    sort: filters.sort,
    limit: PAGE,
  };
  const { data, error, isLoading, mutate } = useSWR(
    `/tenders?${query}`,
    () => unwrap(api.GET("/tenders", { params: { query: apiQuery } })),
    { keepPreviousData: true },
  );
  const [more, setMore] = useState<Schemas["TenderRow"][]>([]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const router = useRouter();
  const now = useNow();

  async function loadMore() {
    if (!data) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const offset = data.items.length + more.length;
      const page = await unwrap(
        api.GET("/tenders", { params: { query: { ...apiQuery, offset } } }),
      );
      setMore([...more, ...page.items]);
    } catch (failure) {
      setMoreError(failure);
    } finally {
      setLoadingMore(false);
    }
  }

  function go(next: Filters) {
    const target = toQuery(next);
    router.push(target ? `/tenders?${target}` : "/tenders");
  }

  const counts = data?.counts;
  const seen = new Set(data?.items.map((item) => item.id));
  const rows = [...(data?.items ?? []), ...more.filter((item) => !seen.has(item.id))];
  const filtered = Boolean(filters.stage || filters.q);

  return (
    <>
      <div
        role="group"
        aria-label="Этап"
        className="-ml-1 flex flex-wrap gap-1 max-sm:-mx-4 max-sm:[scrollbar-width:none] max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4"
      >
        <Pill active={!filters.stage} onClick={() => go({ ...filters, stage: undefined })}>
          Все
        </Pill>
        {STAGE_KEYS.map((stage) => (
          <Pill
            key={stage}
            active={filters.stage === stage}
            count={counts?.[stage]}
            onClick={() => go({ ...filters, stage })}
          >
            {STAGES[stage]}
          </Pill>
        ))}
      </div>
      {isLoading && !data && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      {data && rows.length === 0 && (
        <Empty
          title={filtered ? "Таких лотов нет" : "Лотов пока нет"}
          action={
            filtered ? (
              <Button variant="secondary" onClick={onReset}>
                Сбросить фильтры
              </Button>
            ) : undefined
          }
        >
          {filtered
            ? "Выберите другой этап или поищите по другому слову."
            : "Новые лоты появятся по вашим поискам. Лот с другой площадки можно добавить вручную."}
        </Empty>
      )}
      {rows.length > 0 && (
        <div className="mt-3 overflow-hidden panel">
          <LotHead />
          <ul className="divide-y divide-line">
            {rows.map((tender) => (
              <LotRow key={tender.id} tender={tender} now={now} />
            ))}
          </ul>
        </div>
      )}
      <FormError error={moreError} />
      {data && rows.length < data.total && (
        <Button
          variant="secondary"
          className="mt-4"
          loading={loadingMore}
          onClick={() => void loadMore()}
        >
          Показать ещё
        </Button>
      )}
      {data && data.total > 0 && (
        <p className="mt-3 text-xs text-steel">
          Показано {rows.length} из {data.total} {plural(data.total, "лота", "лотов", "лотов")}
        </p>
      )}
    </>
  );
}

export function TendersView() {
  const params = useSearchParams();
  const router = useRouter();
  const { isOwner } = useSession();
  const { mutate: mutateAll } = useSWRConfig();
  const id = params.get("id");
  const view = readView(params);
  const filters = readFilters(params);
  const [input, setInput] = useState(filters.q);
  const [adding, setAdding] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const addButton = useRef<HTMLButtonElement>(null);
  const source = useSWR("/tenders/source", () => unwrap(api.GET("/tenders/source")));
  const tabs = useRef<HTMLElement>(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    const strip = tabs.current;
    const active = strip?.querySelector<HTMLElement>('[aria-current="page"]');
    if (strip && active && strip.scrollWidth > strip.clientWidth) {
      strip.scrollLeft = active.offsetLeft - strip.offsetLeft - 16;
    }
  }, [view, id]);

  if (id) return <TenderCard id={id} analysis={Boolean(source.data?.analysis)} />;

  function search(value: string) {
    setInput(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      const target = toQuery({ ...filters, q: value.trim() });
      router.replace(target ? `/tenders?${target}` : "/tenders");
    }, 300);
  }

  function closeAdd() {
    setAdding(false);
    requestAnimationFrame(() => addButton.current?.focus());
  }

  return (
    <Page className="max-w-6xl">
      <PageHeader
        title="Закупки"
        actions={
          <Button ref={addButton} onClick={() => setAdding(true)}>
            <Plus aria-hidden />
            Добавить лот
          </Button>
        }
      >
        Находим лоты госзакупок под ваш товар, напоминаем о сроках и помогаем подготовить заявку.
        Подаёте её вы сами на площадке.
      </PageHeader>
      {source.error ? <LoadError error={source.error} retry={() => void source.mutate()} /> : null}
      <nav
        ref={tabs}
        aria-label="Разделы закупок"
        className="relative mb-6 flex gap-5 border-b border-line max-sm:-mx-4 max-sm:[scrollbar-width:none] max-sm:overflow-x-auto max-sm:px-4"
      >
        {(Object.keys(VIEWS) as View[]).map((key) => (
          <Link
            key={key}
            href={key === "lots" ? "/tenders" : `/tenders?view=${key}`}
            aria-current={view === key ? "page" : undefined}
            className={cn(
              "-mb-px flex min-h-11 shrink-0 items-center border-b-2 whitespace-nowrap",
              view === key
                ? "border-ink font-semibold text-ink"
                : "border-transparent text-steel hover:border-control hover:text-ink",
            )}
          >
            {VIEWS[key]}
          </Link>
        ))}
      </nav>
      {view === "board" && <TenderBoard />}
      {view === "calendar" && <DeadlineCalendar />}
      {view === "results" && <TenderResults />}
      {view === "library" && <DocumentLibrary />}
      {view === "profile" && <ProfileForm canEdit={isOwner} />}
      {view === "lots" && (
        <>
          <h2 className="sr-only">Лоты</h2>
          <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="relative w-full min-w-0 sm:max-w-sm sm:flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-steel"
                aria-hidden
              />
              <label htmlFor="tender-search" className="sr-only">
                Поиск по лотам
              </label>
              <input
                id="tender-search"
                type="search"
                value={input}
                maxLength={100}
                onChange={(event) => search(event.target.value)}
                placeholder="Название, заказчик или номер"
                className={cn(control, "min-h-11 pl-9 sm:min-h-10")}
              />
            </div>
            <label className="w-full sm:w-48">
              <span className="sr-only">Порядок</span>
              <select
                value={filters.sort}
                onChange={(event) => {
                  const target = toQuery({
                    ...filters,
                    sort: event.target.value as Filters["sort"],
                  });
                  router.push(target ? `/tenders?${target}` : "/tenders");
                }}
                className={cn(control, "min-h-11 caret pr-9 sm:min-h-10")}
              >
                <option value="deadline">Сначала срочные</option>
                <option value="new">Сначала новые</option>
              </select>
            </label>
          </div>
          <TenderList
            key={toQuery(filters)}
            filters={filters}
            onReset={() => {
              setInput("");
              router.push("/tenders");
            }}
          />
          <Searches source={source.data} isOwner={isOwner} />
        </>
      )}
      {adding && (
        <Modal title="Лот с другой площадки" onClose={closeAdd}>
          <ManualForm
            onCancel={closeAdd}
            onSaved={(saved) => {
              setAdding(false);
              void mutateAll((key) => typeof key === "string" && key.startsWith("/tenders"));
              router.push(`/tenders?id=${saved.id}`);
            }}
          />
        </Modal>
      )}
    </Page>
  );
}
