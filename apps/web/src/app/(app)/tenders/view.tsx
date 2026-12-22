"use client";

import { Pencil, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import useSWR, { useSWRConfig } from "swr";

import { useSession } from "@/components/shell/session";
import { TenderBoard } from "@/components/tenders/board";
import { DeadlineCalendar } from "@/components/tenders/deadlines";
import { ManualForm, SearchForm, type TenderSearch } from "@/components/tenders/forms";
import { DocumentLibrary } from "@/components/tenders/library";
import { ProfileForm } from "@/components/tenders/profile-form";
import { TenderResults } from "@/components/tenders/results";
import { regionName } from "@/components/tenders/regions";
import { Deadline, TenderCard } from "@/components/tenders/tender-card";
import { PORTALS, STAGE_KEYS, STAGES, isStage, type Stage } from "@/components/tenders/tender-math";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { control } from "@/components/ui/field";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import {
  Empty,
  FormError,
  LoadError,
  Loading,
  Page,
  PageHeader,
  Section,
} from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { fullDate, money, plural } from "@/lib/format";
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
    sort: params.get("sort") === "deadline" ? "deadline" : "new",
  };
}

function toQuery(filters: Filters): string {
  const params = new URLSearchParams();
  if (filters.stage) params.set("stage", filters.stage);
  if (filters.q) params.set("q", filters.q);
  if (filters.sort !== "new") params.set("sort", filters.sort);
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

function SearchRow({
  search,
  isOwner,
  onEdit,
  onChanged,
}: {
  search: TenderSearch;
  isOwner: boolean;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function act(run: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await run();
      onChanged();
    } catch (failure) {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  const path = { params: { path: { search_id: search.id } } };
  return (
    <li className="flex flex-col gap-2 py-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className={cn("font-medium wrap-anywhere", !search.is_active && "text-steel")}>
            {search.name}
            {!search.is_active && " · на паузе"}
          </p>
          <p className="text-xs text-steel">
            Нашли: {search.found}
            {search.last_checked_at && ` · проверили ${fullDate(search.last_checked_at)}`}
            {(search.amount_min !== null || search.amount_max !== null) &&
              ` · сумма ${search.amount_min !== null ? `от ${money(search.amount_min)} ` : ""}${
                search.amount_max !== null ? `до ${money(search.amount_max)}` : ""
              }`}
          </p>
        </div>
        {isOwner && (
          <div className="flex flex-wrap gap-1">
            <Button
              variant="ghost"
              loading={busy}
              onClick={() =>
                void act(() =>
                  unwrap(
                    api.PATCH("/tenders/searches/{search_id}", {
                      ...path,
                      body: { is_active: !search.is_active },
                    }),
                  ),
                )
              }
            >
              {search.is_active ? "Пауза" : "Включить"}
            </Button>
            <Button
              variant="ghost"
              className="w-11 px-0"
              aria-label="Изменить поиск"
              onClick={onEdit}
            >
              <Pencil aria-hidden />
            </Button>
            <Button
              variant="ghost"
              className="w-11 px-0"
              aria-label={`Удалить поиск «${search.name}»`}
              disabled={busy}
              onClick={() =>
                void act(() => unwrap(api.DELETE("/tenders/searches/{search_id}", path)))
              }
            >
              <Trash2 aria-hidden />
            </Button>
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        {search.keywords.map((word) => (
          <Chip key={word}>{word}</Chip>
        ))}
        {search.minus_words.map((word) => (
          <Chip key={`minus-${word}`} className="bg-paper text-steel ring-1 ring-line">
            без «{word}»
          </Chip>
        ))}
        {search.regions.map((code) => (
          <Chip key={`kato-${code}`} className="bg-sky-soft">
            {regionName(code)}
          </Chip>
        ))}
      </div>
      <FormError error={error} />
    </li>
  );
}

function Searches({
  source,
  isOwner,
}: {
  source: Schemas["TenderSourceOut"] | undefined;
  isOwner: boolean;
}) {
  const { mutate: mutateAll } = useSWRConfig();
  const { data, error, isLoading, mutate } = useSWR("/tenders/searches", () =>
    unwrap(api.GET("/tenders/searches")),
  );
  const [editing, setEditing] = useState<TenderSearch | "new" | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<unknown>(null);
  const [checked, setChecked] = useState<Schemas["TenderCheckOut"] | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  function open(target: TenderSearch | "new") {
    opener.current = document.activeElement as HTMLElement | null;
    setEditing(target);
  }

  function close() {
    setEditing(null);
    requestAnimationFrame(() => opener.current?.focus());
  }

  async function check() {
    setChecking(true);
    setCheckError(null);
    setChecked(null);
    try {
      setChecked(await unwrap(api.POST("/tenders/check")));
      void mutate();
      void mutateAll((key) => typeof key === "string" && key.startsWith("/tenders"));
    } catch (failure) {
      setCheckError(failure);
    } finally {
      setChecking(false);
    }
  }

  const searches = data ?? [];
  const canCheck = Boolean(source?.connected) && searches.some((search) => search.is_active);

  return (
    <Section
      title="Что ищем"
      description="Раз в час проверяем goszakup.gov.kz по этим словам и пишем о новых лотах в Telegram."
      actions={
        <div className="flex flex-wrap gap-2">
          {canCheck && (
            <Button variant="secondary" loading={checking} onClick={() => void check()}>
              <RefreshCw aria-hidden />
              Проверить сейчас
            </Button>
          )}
          {isOwner && searches.length > 0 && (
            <Button variant="secondary" onClick={() => open("new")}>
              <Plus aria-hidden />
              Добавить поиск
            </Button>
          )}
        </div>
      }
    >
      {isLoading && <Loading />}
      {error ? <LoadError error={error} retry={() => void mutate()} /> : null}
      <FormError error={checkError} />
      {checked && (
        <Notice kind="success" className="mb-3">
          Проверили. Подходящих лотов: {checked.found}, из них новых: {checked.new}.
          {checked.errors > 0 && " Часть поисков не ответила — попробуем ещё раз через час."}
        </Notice>
      )}
      {data && searches.length === 0 && (
        <Empty
          title="Пока нечего искать"
          action={
            isOwner ? (
              <Button onClick={() => open("new")}>
                <Plus aria-hidden />
                Добавить поиск
              </Button>
            ) : undefined
          }
        >
          {isOwner
            ? "Напишите, что вы продаёте, например «бумага офисная, картриджи». Подходящие лоты появятся здесь сами."
            : "Поиски добавляет владелец магазина."}
        </Empty>
      )}
      {searches.length > 0 && (
        <ul className="divide-y divide-line">
          {searches.map((search) => (
            <SearchRow
              key={search.id}
              search={search}
              isOwner={isOwner}
              onEdit={() => open(search)}
              onChanged={() => void mutate()}
            />
          ))}
        </ul>
      )}
      {editing && (
        <Modal title={editing === "new" ? "Новый поиск" : "Изменить поиск"} onClose={close}>
          <SearchForm
            search={editing === "new" ? undefined : editing}
            onCancel={close}
            onSaved={() => {
              void mutate();
              close();
            }}
          />
        </Modal>
      )}
    </Section>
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
        <ul className="mt-3 divide-y divide-line panel">
          {rows.map((tender) => (
            <li key={tender.id}>
              <Link
                href={`/tenders?id=${tender.id}`}
                className="flex flex-col gap-1 px-4 py-3 hover:bg-mist sm:flex-row sm:items-center sm:gap-4"
              >
                <span className="min-w-0 flex-1">
                  <span className="block font-medium wrap-anywhere">{tender.title}</span>
                  <span className="block text-xs wrap-anywhere text-steel">
                    {[tender.customer_name, PORTALS[tender.portal] ?? tender.portal]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm sm:w-80 sm:justify-end">
                  <span className="tnum">{money(tender.amount_kzt)}</span>
                  <Deadline value={tender.deadline_at} className="text-xs" />
                  <span className="rounded-sm bg-haze px-1.5 py-0.5 text-xs">
                    {STAGES[tender.stage as Stage] ?? tender.stage}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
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

  useEffect(() => () => clearTimeout(timer.current), []);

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
    <Page className="max-w-5xl">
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
      {source.data && !source.data.connected && (
        <Notice className="mb-4">
          Автопоиск по goszakup.gov.kz пока не подключён: нужен токен API портала. Лоты с любой
          площадки можно добавлять вручную — сроки, расчёт и чек-лист работают.
        </Notice>
      )}
      <nav
        aria-label="Разделы закупок"
        className="mb-5 -ml-1 flex flex-wrap gap-1 max-sm:-mx-4 max-sm:[scrollbar-width:none] max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4"
      >
        {(Object.keys(VIEWS) as View[]).map((key) => (
          <Link
            key={key}
            href={key === "lots" ? "/tenders" : `/tenders?view=${key}`}
            aria-current={view === key ? "page" : undefined}
            className={cn(
              "flex min-h-11 shrink-0 items-center rounded-md px-3 text-sm whitespace-nowrap sm:min-h-9",
              view === key ? "bg-ink text-paper" : "hover:bg-haze",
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
          <Searches source={source.data} isOwner={isOwner} />
          <div className="mt-6 mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="mr-auto text-lg">Лоты</h2>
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
                <option value="new">Сначала новые</option>
                <option value="deadline">Сначала срочные</option>
              </select>
            </label>
            <div className="relative w-full min-w-0 sm:max-w-xs sm:min-w-56 sm:flex-1">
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
          </div>
          <TenderList
            key={toQuery(filters)}
            filters={filters}
            onReset={() => {
              setInput("");
              router.push("/tenders");
            }}
          />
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
