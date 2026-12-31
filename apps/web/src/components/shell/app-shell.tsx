"use client";

import { Ellipsis, LogOut, Search, X } from "lucide-react";
import Link, { useLinkStatus } from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useId, useRef, useState, type ReactNode } from "react";
import useSWR, { SWRConfig } from "swr";

import { FestiveLayer, FestiveToggle } from "@/components/festive/festive-shell";
import { isDark } from "@/components/scene/daylight";
import { useShopHour } from "@/components/scene/use-shop-hour";
import { LoadError } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { ApiError, errorText, unwrap } from "@/lib/api/errors";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

import { useAttention } from "./attention";
import { BotCard } from "./bot-card";
import { useBotState } from "./bot-state";
import { CommandPalette, openPalette } from "./command-palette";
import { useContentScroll } from "./content-scroll";
import { InboxStream } from "./inbox-stream";
import { DAILY_TABS, SHOP_GROUP, visibleNavGroups, type NavItem } from "./nav";
import { SessionProvider, useSession } from "./session";
import { useWaitingSummary } from "./waiting-summary";
import { Wordmark } from "./wordmark";

function useWaitingCount(): number | undefined {
  const { me, isAdmin } = useSession();
  const { data } = useWaitingSummary(!!me && !isAdmin);
  return data?.counts.waiting;
}

function useWaiting(): number {
  return useWaitingCount() ?? 0;
}

function useNewLeads(): number {
  const { me, isAdmin } = useSession();
  const { data } = useSWR(
    me && !isAdmin ? "/leads?status=new&limit=1" : null,
    () => unwrap(api.GET("/leads", { params: { query: { status: "new", limit: 1 } } })),
    { refreshInterval: 60_000 },
  );
  return data?.counts.new ?? 0;
}

function Badge({ value, label }: { value: number; label: string }) {
  if (value <= 0) return null;
  return (
    <span className="rounded-full bg-sun px-2 text-xs font-semibold text-ink tnum">
      <span className="sr-only">{label}: </span>
      {value}
    </span>
  );
}

function useTitleCounter(waiting: number) {
  useEffect(() => {
    const apply = () => {
      const base = document.title.replace(/^\(\d+\) /, "");
      const next = waiting > 0 ? `(${waiting}) ${base}` : base;
      if (document.title !== next) document.title = next;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [waiting]);
}

/** `false` — сервер не ответил, сессия осталась. */
async function logout(): Promise<boolean> {
  const response = await fetch("/auth/logout", { method: "POST" }).catch(() => null);
  if (!response || response.status >= 500) return false;
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- нужна полная перезагрузка: сбросить сессию
  window.location.href = "/login";
  return true;
}

/** Раздел ещё открывается: нажатие видно сразу, а не когда страница загрузится. */
function Opening() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 animate-pulse rounded-md bg-frame-hover ring-1 ring-frame-line"
    />
  );
}

const ITEM =
  "group relative flex min-h-11 scroll-my-8 items-center gap-3 rounded-md px-3 text-sm transition-colors sm:min-h-10 lg:min-h-8.5 lg:short:min-h-8 lg:shorter:min-h-7.5";

function NavLink({
  item: { href, label, icon: Icon },
  onNavigate,
  children,
}: {
  item: NavItem;
  onNavigate?: () => void;
  children?: ReactNode;
}) {
  const pathname = usePathname();
  const link = useRef<HTMLAnchorElement>(null);
  const active = pathname === href || pathname.startsWith(`${href}/`);

  useEffect(() => {
    if (active) link.current?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return (
    <Link
      ref={link}
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        ITEM,
        active
          ? "bg-paper font-semibold text-ink [&>svg]:text-sky-deep"
          : "text-frame-ink hover:bg-frame-hover",
      )}
    >
      <Opening />
      <Icon className="size-4 shrink-0" aria-hidden />
      <span className="flex-1">{label}</span>
      {children}
    </Link>
  );
}

function Navigation({ onNavigate }: { onNavigate?: () => void }) {
  const waiting = useWaiting();
  const newLeads = useNewLeads();
  const { me, shop, isOwner, isAdmin } = useSession();
  const { data: bot } = useBotState();
  const [leaving, setLeaving] = useState<"busy" | "failed" | null>(null);
  const groups = visibleNavGroups({ isOwner, isAdmin });
  const pinned = groups.find((group) => group.id === SHOP_GROUP);
  const navId = useId();

  return (
    <>
      <div className="relative px-3 pb-3 shorter:pb-2">
        <button
          type="button"
          onClick={openPalette}
          className="flex min-h-11 w-full items-center gap-3 rounded-md bg-frame-hover px-3 text-sm text-frame-muted hover:text-frame-ink sm:min-h-10 lg:short:min-h-9"
        >
          <Search className="size-4 shrink-0" aria-hidden />
          <span className="flex-1 text-left">Поиск</span>
          <kbd className="rounded border border-frame-line px-1.5 text-[11px] max-lg:hidden">
            ⌘K
          </kbd>
        </button>
      </div>
      <nav
        aria-label="Разделы кабинета"
        className="relative flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto [mask-image:linear-gradient(to_bottom,black_calc(100%-1rem),transparent)] px-3 pb-4 lg:gap-3 lg:short:gap-2"
      >
        {groups
          .filter((group) => group !== pinned)
          .map(({ id, label, items }) => {
            const labelId = `${navId}-${id}`;
            return (
              <div key={id}>
                <p id={labelId} className="mb-0.5 px-3 text-xs font-medium text-frame-muted">
                  {label}
                </p>
                <ul aria-labelledby={labelId} className="flex flex-col gap-0.5 lg:short:gap-px">
                  {items.map((item) => (
                    <li key={item.href}>
                      <NavLink item={item} onNavigate={onNavigate}>
                        {item.href === "/dialogs" && <Badge value={waiting} label="Ждут ответа" />}
                        {item.href === "/leads" && <Badge value={newLeads} label="Новые заявки" />}
                      </NavLink>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
      </nav>
      <BotCard onNavigate={onNavigate} />
      <div className="relative border-t border-frame-line px-3 pt-1.5 pb-2">
        <div className="flex min-h-10 items-center gap-1 pl-3 lg:short:min-h-9">
          <p className="flex-1 truncate text-sm font-semibold text-frame-ink">
            {shop?.name ?? me?.tenant_name ?? ""}
          </p>
          <FestiveToggle className="sm:size-8" />
          <button
            type="button"
            disabled={leaving === "busy"}
            onClick={async () => {
              setLeaving("busy");
              if (!(await logout())) setLeaving("failed");
            }}
            aria-label="Выйти"
            title="Выйти"
            className="flex size-11 items-center justify-center rounded-md text-frame-ink hover:bg-frame-hover sm:size-8"
          >
            <LogOut className="size-4" aria-hidden />
          </button>
        </div>
        {leaving === "failed" && (
          <p role="alert" className="px-3 pb-1.5 text-xs font-medium text-frame-ink">
            Выйти не получилось: нет связи с сервером. Попробуйте ещё раз.
          </p>
        )}
        {pinned && (
          <nav aria-label={pinned.label} className="flex flex-col lg:short:gap-px">
            {pinned.items.map((item) => (
              <NavLink key={item.href} item={item} onNavigate={onNavigate}>
                {item.href === "/balance" && bot && (
                  <span
                    className={cn(
                      "text-xs tnum",
                      bot.status === "no_balance"
                        ? "rounded-full bg-sun px-2 font-semibold text-ink"
                        : "opacity-80",
                    )}
                  >
                    {money(bot.balance_kzt)}
                  </span>
                )}
              </NavLink>
            ))}
          </nav>
        )}
      </div>
    </>
  );
}

function MobileTabs({ dark }: { dark: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const pathname = usePathname();
  const params = useSearchParams();
  const waiting = useWaiting();
  const newLeads = useNewLeads();
  const { isOwner, isAdmin } = useSession();
  const tabs = isAdmin
    ? visibleNavGroups({ isOwner, isAdmin }).flatMap((group) => group.items)
    : DAILY_TABS;
  const inThread = pathname === "/dialogs" && params.has("id");
  const more = !tabs.some((tab) => pathname === tab.href);

  useEffect(() => {
    dialog.current?.close();
  }, [pathname]);

  const tab =
    "relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px]";
  return (
    <>
      <nav
        aria-label="Быстрые разделы"
        className={cn(
          "frame fixed inset-x-0 bottom-0 z-20 flex bg-frame pb-[env(safe-area-inset-bottom)] text-frame-muted lg:hidden",
          inThread && "hidden",
        )}
      >
        {tabs.map(({ href, label, icon: Icon }) => {
          const active = pathname === href;
          const count = href === "/dialogs" ? waiting : href === "/leads" ? newLeads : 0;
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={cn(
                tab,
                active &&
                  "font-semibold text-frame-ink [&>svg]:rounded-full [&>svg]:bg-paper [&>svg]:p-0.5 [&>svg]:text-sky-deep",
              )}
            >
              <Icon className="size-5" aria-hidden />
              {label}
              {count > 0 && (
                <span className="absolute top-1.5 left-1/2 ml-2 rounded-full bg-sun px-1.5 text-[10px] font-semibold text-ink tnum">
                  <span className="sr-only">
                    {href === "/dialogs" ? "Ждут ответа: " : "Новые заявки: "}
                  </span>
                  {count}
                </span>
              )}
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => dialog.current?.showModal()}
          className={cn(tab, more && "font-semibold text-frame-ink")}
        >
          <Ellipsis className="size-5" aria-hidden />
          Ещё
        </button>
      </nav>
      <dialog
        ref={dialog}
        aria-label="Меню"
        className="frame m-0 ml-auto h-dvh max-h-none w-[min(20rem,85vw)] max-w-none bg-frame text-frame-ink"
        onClick={(event) => {
          if (event.target === dialog.current) dialog.current?.close();
        }}
      >
        <div className="flex h-full flex-col">
          <div className="flex h-14 shrink-0 items-center justify-between px-6">
            <Wordmark tone={dark ? "paper" : "ink"} />
            <button
              type="button"
              onClick={() => dialog.current?.close()}
              aria-label="Закрыть меню"
              className="-mr-2 flex size-11 items-center justify-center rounded-md hover:bg-frame-hover"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <Navigation onNavigate={() => dialog.current?.close()} />
        </div>
      </dialog>
    </>
  );
}

function MobileHeader({ dark }: { dark: boolean }) {
  return (
    <header className="frame sticky top-0 z-20 flex h-14 items-center justify-between bg-frame px-4 text-frame-ink lg:hidden">
      <Link href="/overview" aria-label="Satushy, на главную">
        <Wordmark tone={dark ? "paper" : "ink"} />
      </Link>
      <button
        type="button"
        onClick={openPalette}
        aria-label="Поиск"
        className="-mr-2 flex size-11 items-center justify-center rounded-md"
      >
        <Search className="size-5" aria-hidden />
      </button>
    </header>
  );
}

function Banners() {
  const { me, shop, isOwner, isAdmin } = useSession();
  const pathname = usePathname();
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  if (
    !me?.demo &&
    !me?.impersonated_by &&
    !(isOwner && !isAdmin && shop?.status === "onboarding" && pathname !== "/setup")
  )
    return null;
  return (
    <aside aria-label="Напоминания">
      {me?.demo && (
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 bg-sun px-4 py-2 text-sm text-ink sm:px-8">
          <span>
            Это демо-магазин «{me.tenant_name}»: диалоги и заявки ненастоящие, бот отвечает
            по-настоящему.
          </span>
          <a href="/signup" className="font-semibold underline underline-offset-2">
            Подключить свой магазин
          </a>
        </div>
      )}
      {me?.impersonated_by && (
        <div className="on-ink flex flex-wrap items-center justify-between gap-2 bg-ink-soft px-4 py-2 text-sm text-paper sm:px-8">
          <span>Вы вошли как клиент «{me.tenant_name}». Каждое изменение пишется в журнал.</span>
          <button
            type="button"
            disabled={leaving}
            className="font-medium underline underline-offset-2"
            onClick={async () => {
              setLeaving(true);
              setLeaveError(null);
              try {
                await unwrap(api.DELETE("/admin/impersonate"));
                window.location.replace(new URL("/admin", window.location.origin));
              } catch (error) {
                setLeaveError(errorText(error));
                setLeaving(false);
              }
            }}
          >
            Выйти из режима
          </button>
          {leaveError && (
            <span role="alert" className="w-full text-sun">
              {leaveError}
            </span>
          )}
        </div>
      )}
      {isOwner && !isAdmin && shop?.status === "onboarding" && pathname !== "/setup" && (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-sky/40 bg-sky-soft px-4 py-2.5 text-sm sm:px-8",
            pathname === "/dialogs" && "max-lg:hidden",
          )}
        >
          <span>Настройка магазина не закончена.</span>
          <Link
            href={`/setup?step=${shop.onboarding_step}`}
            className="font-medium underline underline-offset-2"
          >
            Продолжить настройку
          </Link>
        </div>
      )}
    </aside>
  );
}

function Frame({ children }: { children: ReactNode }) {
  const { me, isAdmin, error, retry } = useSession();
  const pathname = usePathname();
  const router = useRouter();
  const strayAdmin = isAdmin && !pathname.startsWith("/admin");
  useEffect(() => {
    if (strayAdmin) router.replace("/admin");
  }, [strayAdmin, router]);
  const hour = useShopHour();
  const dark = hour !== null && isDark(hour);
  const waiting = useWaitingCount();
  useTitleCounter(waiting ?? 0);
  useAttention(waiting);
  const content = useContentScroll();
  return (
    <div
      data-sky={dark ? "night" : "day"}
      className="min-h-svh bg-frame lg:grid lg:grid-cols-[16rem_minmax(0,1fr)]"
    >
      <a
        href="#content"
        className="absolute top-2 left-2 z-50 -translate-y-20 rounded-md bg-ink px-3 py-2 text-sm text-paper focus:translate-y-0"
      >
        Перейти к содержимому
      </a>
      <aside className="frame sticky top-0 hidden h-svh flex-col overflow-hidden bg-frame lg:flex">
        <FestiveLayer
          garland
          density={4}
          className="bottom-auto h-24 [mask-image:linear-gradient(to_bottom,black_40%,transparent)]"
        />
        <div className="relative px-6 pt-7 pb-5 short:pt-6 short:pb-4 shorter:pt-5 shorter:pb-3">
          <Link href="/overview" aria-label="Satushy, на главную">
            <Wordmark tone={dark ? "paper" : "ink"} />
          </Link>
        </div>
        <Navigation />
      </aside>
      <MobileHeader dark={dark} />
      <div
        ref={content}
        data-page-scroll
        className={cn(
          // relative: без него подписи sr-only внутри страницы растягивают весь документ.
          "relative flex min-w-0 flex-col bg-canvas max-lg:min-h-[calc(100svh-3.5rem)] lg:h-svh lg:overflow-y-auto lg:overscroll-none lg:rounded-l-xl",
          pathname !== "/dialogs" && "max-lg:pb-16",
        )}
      >
        <Banners />
        <main
          id="content"
          tabIndex={-1}
          className="flex min-h-0 flex-1 flex-col focus:outline-none"
        >
          {error ? (
            <div className="px-4 sm:px-8">
              <LoadError error={error} retry={retry} />
            </div>
          ) : (
            !strayAdmin && children
          )}
        </main>
      </div>
      <Suspense fallback={null}>
        <MobileTabs dark={dark} />
      </Suspense>
      <CommandPalette />
      {me && !isAdmin && <InboxStream shop={me.tenant_id} />}
    </div>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  return (
    <SWRConfig
      value={{
        shouldRetryOnError: (error) => !(error instanceof ApiError && error.status < 500),
        errorRetryCount: 3,
        dedupingInterval: 1000,
      }}
    >
      <SessionProvider>
        <Frame>{children}</Frame>
      </SessionProvider>
    </SWRConfig>
  );
}
