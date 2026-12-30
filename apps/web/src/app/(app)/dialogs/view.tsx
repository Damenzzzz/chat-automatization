"use client";

import { MessagesSquare, Search } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import useSWR from "swr";

import { CHANNEL_NAMES, customerName, LEAD_STATUS } from "@/components/dialogs/labels";
import { Kbd, plainKey } from "@/components/dialogs/keys";
import { Thread } from "@/components/dialogs/thread";
import { useWaitingSummary } from "@/components/shell/waiting-summary";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { Empty, FormError, LoadError, Loading } from "@/components/ui/page";
import { api, type Schemas } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { waitedFor, whenShort } from "@/lib/format";
import { cn } from "@/lib/utils";

type Row = Schemas["ConversationRow"];
type Filter = "all" | "bot" | "human" | "leads" | "mine" | "unassigned";

const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "Все" },
  { value: "bot", label: "Бот" },
  { value: "human", label: "Менеджер" },
  { value: "leads", label: "Заявки" },
  { value: "mine", label: "Мои" },
  { value: "unassigned", label: "Без ответственного" },
];

const EMPTY: Record<Filter, { title: string; text: string }> = {
  all: {
    title: "Диалогов пока нет",
    text: "Подключите канал, и переписки покупателей появятся здесь.",
  },
  bot: { title: "Бот сейчас ни с кем не говорит", text: "Новые диалоги появятся здесь сами." },
  human: {
    title: "Нет диалогов у менеджера",
    text: "Сюда попадают диалоги, которые перехватили или которые бот передал.",
  },
  leads: {
    title: "Заявок пока нет",
    text: "Когда покупатель оставит заявку, диалог появится здесь.",
  },
  mine: {
    title: "За вами нет диалогов",
    text: "Диалог становится вашим, когда вы его перехватываете или вас назначают.",
  },
  unassigned: {
    title: "Все диалоги у менеджеров разобраны",
    text: "Здесь появятся диалоги, которые бот передал человеку, но их ещё никто не взял.",
  },
};

function dialogsHref(filter: Filter, tag: string | null, id?: string): string {
  const params = new URLSearchParams();
  if (id) params.set("id", id);
  if (filter !== "all") params.set("filter", filter);
  if (tag) params.set("tag", tag);
  const query = params.toString();
  return query ? `/dialogs?${query}` : "/dialogs";
}

const ROLE_PREFIX: Record<string, string> = { bot: "Бот: ", manager: "Вы: " };

function RowLink({
  row,
  active,
  filter,
  tag,
}: {
  row: Row;
  active: boolean;
  filter: Filter;
  tag: string | null;
}) {
  return (
    <Link
      href={dialogsHref(filter, tag, row.id)}
      aria-current={active ? "true" : undefined}
      data-dialog-row={row.id}
      className={cn(
        "block border-l-4 py-3 pr-4 pl-3 hover:bg-mist",
        row.waiting ? "border-sun" : "border-transparent",
        active && "bg-sky-soft hover:bg-sky-soft",
      )}
    >
      <span className="flex items-baseline justify-between gap-3">
        <span className={cn("min-w-0 truncate", row.waiting ? "font-bold" : "font-medium")}>
          {row.waiting && <span className="sr-only">Ждёт ответа. </span>}
          {customerName(row)}
        </span>
        {row.waiting ? (
          <span className="shrink-0 rounded-full bg-sun px-2 text-xs font-semibold tnum">
            <span className="sr-only">ждёт </span>
            {waitedFor(row.last_message_at)}
          </span>
        ) : (
          <span className="shrink-0 text-xs text-steel tnum">{whenShort(row.last_message_at)}</span>
        )}
      </span>
      <span className={cn("mt-0.5 line-clamp-2 text-sm", row.waiting ? "text-ink" : "text-steel")}>
        {ROLE_PREFIX[row.preview_role ?? ""] ?? ""}
        {row.preview ?? "Голосовое сообщение"}
      </span>
      <span className="mt-1 flex flex-wrap gap-x-2 gap-y-0.5 text-xs text-steel">
        <span>{CHANNEL_NAMES[row.channel ?? ""] ?? row.channel}</span>
        {row.mode === "human" && (
          <span className="font-medium text-ink">
            {row.assignee_name ? `у менеджера: ${row.assignee_name}` : "у менеджера"}
          </span>
        )}
        {row.mode !== "human" && row.assignee_name && <span>{row.assignee_name}</span>}
        {row.lead_status && (
          <span className="font-medium text-ink">
            заявка: {LEAD_STATUS[row.lead_status].toLowerCase()}
          </span>
        )}
      </span>
      {row.tags.length > 0 && (
        <span className="mt-1.5 flex flex-wrap gap-1">
          {row.tags.slice(0, 2).map((item) => (
            <Chip key={item} className="max-w-36">
              {item}
            </Chip>
          ))}
          {row.tags.length > 2 && (
            <span className="text-xs text-steel">+{row.tags.length - 2}</span>
          )}
        </span>
      )}
    </Link>
  );
}

function Group({ title, rows, children }: { title: string; rows: number; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <h2 className="sticky top-0 z-10 flex items-baseline justify-between border-b border-line bg-canvas px-4 py-1.5 font-sans text-xs font-semibold tracking-normal text-steel">
        {title}
        <span className="tnum">{rows}</span>
      </h2>
      {children}
    </section>
  );
}

function List({
  filter,
  tag,
  activeId,
}: {
  filter: Filter;
  tag: string | null;
  activeId: string | null;
}) {
  const [pages, setPages] = useState<Record<string, Row[]>>({});
  const [next, setNext] = useState<string | null | undefined>(undefined);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<unknown>(null);
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");

  useEffect(() => {
    const timer = setTimeout(() => {
      setQ(input.trim());
      setNext(undefined);
    }, 300);
    return () => clearTimeout(timer);
  }, [input]);

  const { data, error, isLoading, mutate } = useSWR(
    `/conversations?filter=${filter}&q=${q}&tag=${tag ?? ""}`,
    () =>
      unwrap(
        api.GET("/conversations", {
          params: { query: { filter, q: q || undefined, tag: tag ?? undefined } },
        }),
      ),
    { keepPreviousData: true },
  );
  const { data: tags } = useSWR("/conversations/tags", () =>
    unwrap(api.GET("/conversations/tags")),
  );

  const counts = data?.counts;
  const bucket = `${filter}:${q}:${tag ?? ""}`;
  const more = pages[bucket] ?? [];
  const cursor = next === undefined ? data?.next_before : next;

  async function loadMore() {
    if (!cursor) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await unwrap(
        api.GET("/conversations", {
          params: { query: { filter, before: cursor, q: q || undefined, tag: tag ?? undefined } },
        }),
      );
      setPages({ ...pages, [bucket]: [...more, ...page.items] });
      setNext(page.next_before ?? null);
    } catch (failure) {
      setMoreError(failure);
    } finally {
      setLoadingMore(false);
    }
  }

  // Вернулись к фильтру — страницы читаются заново и могут повторить уже показанные строки.
  const unique = new Map((data?.items ?? []).map((row) => [row.id, row]));
  for (const row of more) if (!unique.has(row.id)) unique.set(row.id, row);
  const rows = [...unique.values()];
  const waiting = rows.filter((row) => row.waiting);
  const rest = rows.filter((row) => !row.waiting);
  const ordered = [...waiting, ...rest];
  const router = useRouter();
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    function onKey(event: globalThis.KeyboardEvent) {
      const key = plainKey(event);
      if (key === "/") {
        event.preventDefault();
        search.current?.focus();
        return;
      }
      if ((key !== "j" && key !== "k") || ordered.length === 0) return;
      event.preventDefault();
      const index = ordered.findIndex((row) => row.id === activeId);
      const step = key === "j" ? 1 : -1;
      const target =
        index === -1
          ? ordered[0]
          : ordered[Math.min(ordered.length - 1, Math.max(0, index + step))];
      if (target && target.id !== activeId) {
        router.push(dialogsHref(filter, tag, target.id));
        document
          .querySelector(`[data-dialog-row="${target.id}"]`)
          ?.scrollIntoView({ block: "nearest" });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function renderRows(list: Row[]) {
    return (
      <ul className="divide-y divide-line">
        {list.map((row) => (
          <li key={row.id}>
            <RowLink row={row} active={row.id === activeId} filter={filter} tag={tag} />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <>
      <div className="border-b border-line px-4 pt-5 pb-3">
        <p aria-hidden className="display text-2xl">
          Диалоги
        </p>
        <div className="relative mt-3">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-steel"
            aria-hidden
          />
          <label htmlFor="dialog-search" className="sr-only">
            Поиск по диалогам
          </label>
          <input
            id="dialog-search"
            ref={search}
            type="search"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            placeholder="Имя, телефон или текст"
            className="min-h-11 w-full rounded-md border border-control bg-paper pr-3 pl-9 text-base hover:border-ink sm:min-h-10 sm:text-sm"
          />
        </div>
        <nav
          aria-label="Фильтр диалогов"
          className="-mx-4 mt-3 flex [scrollbar-width:none] gap-1 overflow-x-auto px-3"
        >
          {FILTERS.map((item) => {
            const active = item.value === filter;
            const value = counts?.[item.value];
            return (
              <Link
                key={item.value}
                href={dialogsHref(item.value, tag)}
                aria-current={active ? "true" : undefined}
                onClick={() => setNext(undefined)}
                className={cn(
                  "flex min-h-11 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap sm:min-h-9",
                  active ? "bg-ink text-paper" : "text-ink hover:bg-haze",
                )}
              >
                {item.label}
                {value !== undefined && value > 0 && (
                  <span className={cn("text-xs tnum", active ? "text-haze" : "text-steel")}>
                    {value}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
        {tags && tags.length > 0 && (
          <nav
            aria-label="Фильтр по метке"
            className="-mx-4 mt-2 flex [scrollbar-width:none] gap-1.5 overflow-x-auto px-4"
          >
            {tags.slice(0, 12).map((item) => {
              const active = item.tag === tag;
              return (
                <Link
                  key={item.tag}
                  href={dialogsHref(filter, active ? null : item.tag)}
                  aria-current={active ? "true" : undefined}
                  onClick={() => setNext(undefined)}
                  className={cn(
                    "flex min-h-9 max-w-48 shrink-0 items-center gap-1 rounded-full px-2.5 text-xs",
                    active ? "bg-ink text-paper" : "bg-haze text-ink hover:bg-line",
                  )}
                >
                  <span className="truncate">{item.tag}</span>
                  <span className={cn("tnum", active ? "text-haze" : "text-steel")}>
                    {item.count}
                  </span>
                </Link>
              );
            })}
          </nav>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {isLoading && !data && <Loading className="px-4" />}
        {error ? (
          <div className="px-4">
            <LoadError error={error} retry={() => void mutate()} />
          </div>
        ) : null}
        {data && rows.length === 0 && (
          <div className="px-4">
            {q || tag ? (
              <Empty title="Ничего не нашлось">
                {tag && !q
                  ? `С меткой «${tag}» здесь диалогов нет.`
                  : "Проверьте написание или поищите по телефону."}
              </Empty>
            ) : (
              <Empty title={EMPTY[filter].title}>{EMPTY[filter].text}</Empty>
            )}
          </div>
        )}
        {waiting.length > 0 && rest.length > 0 ? (
          <>
            <Group title="Ждут ответа" rows={waiting.length}>
              {renderRows(waiting)}
            </Group>
            <Group title="Остальные" rows={rest.length}>
              {renderRows(rest)}
            </Group>
          </>
        ) : (
          renderRows(ordered)
        )}
        {cursor && (
          <div className="flex flex-col gap-3 p-4">
            <FormError error={moreError} />
            <Button
              variant="secondary"
              className="w-full"
              loading={loadingMore}
              onClick={() => void loadMore()}
            >
              Показать ещё
            </Button>
          </div>
        )}
      </div>
    </>
  );
}

async function findOldestWaiting(signal: AbortSignal): Promise<Row | undefined> {
  let before: string | undefined;
  let oldest: Row | undefined;
  do {
    const page: Schemas["ConversationList"] = await unwrap(
      api.GET("/conversations", {
        params: { query: { filter: "human", limit: 100, before } },
        signal,
      }),
    );
    for (const row of page.items) {
      if (row.waiting) oldest = row;
    }
    before = page.next_before ?? undefined;
  } while (before && !signal.aborted);
  return oldest;
}

const HOTKEYS: [string[], string][] = [
  [["J", "K"], "следующий и предыдущий диалог"],
  [["/"], "поиск"],
  [["R"], "написать ответ"],
  [["T"], "перехватить или вернуть боту"],
];

function WaitingPanel() {
  const { data, mutate } = useWaitingSummary();
  const waiting = data?.counts.waiting ?? 0;
  const router = useRouter();
  const request = useRef<AbortController>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [missing, setMissing] = useState(false);

  useEffect(() => () => request.current?.abort(), []);

  async function openOldest() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    setMissing(false);
    try {
      const oldest = await findOldestWaiting(controller.signal);
      if (controller.signal.aborted) return;
      if (oldest) {
        router.push(dialogsHref("human", null, oldest.id));
      } else {
        setMissing(true);
        void mutate();
      }
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setLoading(false);
      }
    }
  }

  return (
    <div className="flex flex-1 flex-col justify-center gap-4 bg-canvas px-8 py-10 sm:px-14">
      {waiting > 0 ? (
        <>
          <p className="display max-w-md text-4xl leading-tight">Ждут ответа: {waiting}</p>
          <p className="max-w-sm text-steel">
            Покупатели написали, а бот передал их вам. Начните с того, кто ждёт дольше всех.
          </p>
          <div>
            <Button variant="glow" loading={loading} onClick={() => void openOldest()}>
              Открыть самый давний
            </Button>
          </div>
          {missing && <p role="status">Очередь обновилась. Попробуйте ещё раз.</p>}
          {error ? <LoadError error={error} /> : null}
        </>
      ) : (
        <>
          <MessagesSquare className="size-7 text-steel" aria-hidden />
          <p className="display text-2xl">Выберите диалог слева.</p>
          <p className={cn("max-w-sm text-sm text-steel", !data && "invisible")}>
            Никто не ждёт менеджера: бот отвечает сам. Если покупателю понадобится человек, он
            появится в начале списка.
          </p>
        </>
      )}
      <dl className="mt-6 grid max-w-sm grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm text-steel max-lg:hidden">
        {HOTKEYS.map(([keys, text]) => (
          <div key={text} className="contents">
            <dt className="flex gap-1">
              {keys.map((key) => (
                <Kbd key={key}>{key}</Kbd>
              ))}
            </dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function DialogsView() {
  const params = useSearchParams();
  const id = params.get("id");
  const raw = params.get("filter");
  const filter: Filter = FILTERS.some((item) => item.value === raw) ? (raw as Filter) : "all";
  const tag = params.get("tag");

  return (
    <div
      className={cn(
        "flex min-h-0 lg:flex-1",
        id ? "max-lg:h-[calc(100dvh-3.5rem)]" : "max-lg:h-[calc(100dvh-7rem)]",
      )}
    >
      <h1 className="sr-only">Диалоги</h1>
      <div
        className={cn(
          "flex min-h-0 w-full flex-col border-r border-line lg:w-80 lg:shrink-0 2xl:w-96",
          id && "max-lg:hidden",
        )}
      >
        <List filter={filter} tag={tag} activeId={id} />
      </div>
      <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", !id && "max-lg:hidden")}>
        {id ? <Thread key={id} id={id} listHref={dialogsHref(filter, tag)} /> : <WaitingPanel />}
      </div>
    </div>
  );
}
