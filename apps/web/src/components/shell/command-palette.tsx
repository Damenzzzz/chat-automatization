"use client";

import { CornerDownLeft, LoaderCircle, Search, X, type LucideIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useMemo, useRef, useState, type KeyboardEvent } from "react";
import useSWR from "swr";

import { customerName } from "@/components/dialogs/labels";
import { confirmLeave } from "@/components/ui/form-footer";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { visibleNavGroups } from "./nav";
import { useSession } from "./session";

const EVENT = "satushy:palette";
const MIN_QUERY = 2;

type Entry = {
  group: string;
  label: string;
  hint?: string;
  aside?: string;
  href: string;
  icon?: LucideIcon;
};

const ACTIONS: (Entry & { ownerOnly?: boolean })[] = [
  { group: "Действия", label: "Пополнить баланс", href: "/balance", ownerOnly: true },
  { group: "Действия", label: "Загрузить новый прайс", href: "/products?import=1" },
  { group: "Действия", label: "Добавить статью в базу знаний", href: "/knowledge?new=1" },
  { group: "Действия", label: "Диалоги, которые ждут ответа", href: "/dialogs?filter=human" },
  { group: "Действия", label: "Новые заявки", href: "/leads?status=new" },
  { group: "Действия", label: "Заявки, по которым пора напомнить", href: "/leads?due=1" },
  {
    group: "Действия",
    label: "Напоминания покупателям на одобрение",
    href: "/services?service=followup",
  },
];

export function openPalette() {
  window.dispatchEvent(new Event(EVENT));
}

export function CommandPalette() {
  const dialog = useRef<HTMLDialogElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const router = useRouter();
  const { isOwner, isAdmin } = useSession();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  /** Enter нажали раньше, чем пришли результаты: откроем первый, как только придут. */
  const enterEarly = useRef(false);

  useEffect(() => {
    const show = () => {
      setInput("");
      setQ("");
      setActive(0);
      setOpen(true);
      if (!dialog.current?.open) dialog.current?.showModal();
    };
    const hotkey = (event: globalThis.KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        (event.code === "KeyK" || event.key.toLowerCase() === "k")
      ) {
        event.preventDefault();
        show();
      }
    };
    window.addEventListener(EVENT, show);
    window.addEventListener("keydown", hotkey);
    return () => {
      window.removeEventListener(EVENT, show);
      window.removeEventListener("keydown", hotkey);
    };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setQ(input.trim()), 200);
    return () => clearTimeout(timer);
  }, [input]);

  const searching = open && q.length >= MIN_QUERY;
  const products = useSWR(
    searching && !isAdmin ? `/products?palette=${q}` : null,
    () => unwrap(api.GET("/products", { params: { query: { q, limit: 5 } } })),
    { keepPreviousData: true },
  );
  const dialogs = useSWR(
    searching && !isAdmin ? `/conversations?palette=${q}` : null,
    () => unwrap(api.GET("/conversations", { params: { query: { q, limit: 5 } } })),
    { keepPreviousData: true },
  );
  const customers = useSWR(
    searching && !isAdmin ? `/customers?palette=${q}` : null,
    () => unwrap(api.GET("/customers", { params: { query: { q, limit: 5 } } })),
    { keepPreviousData: true },
  );
  const leads = useSWR(
    searching && !isAdmin ? `/leads?palette=${q}` : null,
    () => unwrap(api.GET("/leads", { params: { query: { q, limit: 5 } } })),
    { keepPreviousData: true },
  );
  const loading =
    searching &&
    (products.isLoading || dialogs.isLoading || customers.isLoading || leads.isLoading);
  const typed = input.trim();
  const settling = open && typed.length >= MIN_QUERY && (typed !== q || loading);
  const failed =
    searching && Boolean(products.error || dialogs.error || customers.error || leads.error);

  const { entries, pages } = useMemo(() => {
    const needle = typed.toLowerCase();
    const sections = visibleNavGroups({ isOwner, isAdmin }).flatMap<Entry>(({ label, items }) =>
      items.map(({ href, label: name, icon }) => ({ href, label: name, icon, group: label })),
    );
    const actions = ACTIONS.filter((action) => !isAdmin && (!action.ownerOnly || isOwner));
    const pages = [...sections, ...actions].filter((page) =>
      page.label.toLowerCase().includes(needle),
    );
    if (!searching) return { entries: pages, pages };
    const found: Entry[] = [
      ...(products.data?.items ?? []).map((item) => ({
        group: "Товары",
        label: item.name,
        hint: item.sku ?? undefined,
        aside: item.price !== null && item.price !== undefined ? money(item.price) : undefined,
        href: `/products?id=${item.id}`,
      })),
      ...(customers.data?.items ?? []).map((row) => ({
        group: "Покупатели",
        label: row.name || row.phone || "Без имени",
        hint: row.name && row.phone ? row.phone : undefined,
        href: `/customers?id=${row.id}`,
      })),
      ...(leads.data?.items ?? []).map((row) => ({
        group: "Заявки",
        label: `Заявка № ${row.number}`,
        hint: row.contact_name ?? row.contact_phone ?? undefined,
        aside: row.total_kzt !== null ? money(row.total_kzt) : undefined,
        href: `/leads?id=${row.id}`,
      })),
      ...(dialogs.data?.items ?? []).map((row) => ({
        group: "Диалоги",
        label: customerName(row),
        hint: row.preview ?? undefined,
        href: `/dialogs?id=${row.id}`,
      })),
    ];
    return { entries: [...found, ...pages], pages };
  }, [typed, searching, isOwner, isAdmin, products.data, dialogs.data, customers.data, leads.data]);

  useEffect(() => {
    list.current
      ?.querySelector<HTMLElement>(`#palette-${active}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function close() {
    dialog.current?.close();
  }

  function go(entry: Entry | undefined) {
    if (!entry || !confirmLeave()) return;
    close();
    router.push(entry.href);
  }

  const openFirst = useEffectEvent(() => go(entries[0]));
  useEffect(() => {
    if (settling || !enterEarly.current) return;
    enterEarly.current = false;
    openFirst();
  }, [settling]);

  function enter() {
    if (!settling || active > 0) return go(entries[active]);
    // Список на экране ещё от прошлого запроса, а разделы уже отобраны по новому.
    if (pages.length > 0) return go(pages[0]);
    enterEarly.current = true;
  }

  function keydown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActive((value) => (value + step + entries.length) % Math.max(entries.length, 1));
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActive(event.key === "Home" ? 0 : Math.max(entries.length - 1, 0));
    } else if (event.key === "Enter") {
      event.preventDefault();
      enter();
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-label="Поиск по кабинету"
      onClose={() => {
        enterEarly.current = false;
        setOpen(false);
      }}
      onClick={(event) => {
        if (event.target === dialog.current) close();
      }}
      className={cn(
        "m-auto mt-[12vh] max-h-[min(40rem,76vh)] w-[min(40rem,calc(100vw-2rem))] max-w-none animate-sheet flex-col overflow-hidden rounded-[28px] bg-paper p-0 text-ink open:flex",
        "max-sm:mt-0 max-sm:h-dvh max-sm:max-h-none max-sm:w-full max-sm:rounded-none",
      )}
    >
      <div className="flex items-center gap-3 border-b border-line px-5 sm:px-6">
        <Search className="size-5 shrink-0 text-steel" aria-hidden />
        <label htmlFor="palette-search" className="sr-only">
          Что найти
        </label>
        <input
          id="palette-search"
          autoFocus
          value={input}
          onChange={(event) => {
            enterEarly.current = false;
            setInput(event.target.value);
            setActive(0);
          }}
          onKeyDown={keydown}
          placeholder="Товар, покупатель или раздел"
          className="min-h-16 min-w-0 flex-1 bg-transparent text-xl outline-none placeholder:text-steel/80 sm:min-h-[4.5rem]"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-results"
          aria-activedescendant={entries[active] ? `palette-${active}` : undefined}
        />
        {loading && (
          <LoaderCircle className="size-5 shrink-0 animate-spin text-steel" aria-hidden />
        )}
        <button
          type="button"
          onClick={close}
          aria-label="Закрыть"
          className="-mr-2 flex size-11 shrink-0 items-center justify-center rounded-md text-steel hover:bg-mist hover:text-ink sm:hidden"
        >
          <X className="size-5" aria-hidden />
        </button>
        <kbd className="hidden rounded-sm bg-mist px-1.5 py-0.5 text-xs text-steel sm:block">
          Esc
        </kbd>
      </div>
      <p role="status" className="sr-only">
        {loading ? "Ищем" : searching ? `Найдено: ${entries.length}` : ""}
      </p>
      <ul
        ref={list}
        id="palette-results"
        role="listbox"
        aria-label="Результаты"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 sm:px-3"
      >
        {failed && (
          <li className="px-3 pt-3 text-sm text-alert">
            Поиск по товарам и диалогам не ответил. Разделы ниже работают.
          </li>
        )}
        {entries.length === 0 && !loading && (
          <li className="px-3 py-8">
            <p className="display text-lg">Ничего не нашлось</p>
            <p className="mt-1 text-sm text-steel">
              Попробуйте артикул, телефон покупателя или слово из переписки.
            </p>
          </li>
        )}
        {entries.map((entry, index) => {
          const Icon = entry.icon;
          return (
            <li key={`${entry.group}-${entry.href}-${index}`} role="presentation">
              {entry.group !== entries[index - 1]?.group && (
                <p
                  role="presentation"
                  className="px-3 pt-4 pb-1.5 text-[13px] font-semibold text-steel"
                >
                  {entry.group}
                </p>
              )}
              <button
                type="button"
                id={`palette-${index}`}
                role="option"
                aria-selected={index === active}
                tabIndex={-1}
                onMouseMove={() => setActive(index)}
                onClick={() => go(entry)}
                className={cn(
                  "group flex min-h-12 w-full items-center gap-3 rounded-md px-3 py-1.5 text-left sm:min-h-10",
                  index === active ? "bg-sky-soft" : "hover:bg-mist",
                )}
              >
                {Icon && <Icon className="size-[18px] shrink-0 text-steel" aria-hidden />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{entry.label}</span>
                  {entry.hint && (
                    <span className="block truncate text-sm text-steel">{entry.hint}</span>
                  )}
                </span>
                {entry.aside && (
                  <span className="shrink-0 text-sm font-semibold tnum">{entry.aside}</span>
                )}
                <CornerDownLeft
                  className={cn(
                    "size-4 shrink-0 text-steel",
                    index === active ? "max-sm:hidden" : "invisible",
                  )}
                  aria-hidden
                />
              </button>
            </li>
          );
        })}
      </ul>
      <p className="hidden gap-5 border-t border-line px-6 py-3 text-xs text-steel sm:flex">
        <span>
          <kbd className="font-sans font-semibold text-ink">↑ ↓</kbd> выбрать
        </span>
        <span>
          <kbd className="font-sans font-semibold text-ink">Enter</kbd> открыть
        </span>
      </p>
    </dialog>
  );
}
