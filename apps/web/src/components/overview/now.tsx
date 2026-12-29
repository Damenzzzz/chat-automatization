"use client";

import { useMemo, type ReactNode } from "react";
import useSWR from "swr";

import { useNeedsOwner } from "@/components/chains/use-steps";
import { isDark } from "@/components/scene/daylight";
import { gather, lastMessage } from "@/components/scene/guests";
import { displayFor, type GuestTone } from "@/components/scene/layout";
import { ShopSceneView, TONE_DOT } from "@/components/scene/shop-scene-view";
import { useNarrow } from "@/components/scene/use-narrow";
import { useShopHour } from "@/components/scene/use-shop-hour";
import { useSession } from "@/components/shell/session";
import { LoadError } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

const LEGEND: { tone: GuestTone; label: string }[] = [
  { tone: "waiting", label: "Ждут вас" },
  { tone: "bot", label: "Ведёт бот" },
  { tone: "human", label: "Ведёт менеджер" },
  { tone: "done", label: "Заказ выполнен" },
];

function headline(waiting: number, decisions: number, total: number): string {
  if (waiting > 0) {
    return `${count(waiting)} ${plural(waiting, "покупатель ждёт", "покупателя ждут", "покупателей ждут")} вас`;
  }
  if (decisions > 0) {
    return `${count(decisions)} ${plural(decisions, "решение", "решения", "решений")} за вами`;
  }
  return total > 0 ? "Бот справляется сам" : "Пока тихо";
}

export function Now({ children }: { children?: ReactNode }) {
  const { shop, me } = useSession();
  const hour = useShopHour() ?? 11;
  const narrow = useNarrow();
  const { data, error, mutate } = useSWR(
    "/conversations?now",
    () => unwrap(api.GET("/conversations", { params: { query: { limit: 100 } } })),
    { refreshInterval: 60_000 },
  );
  const decisions = useNeedsOwner().data?.total ?? 0;
  const demo = me?.demo ?? false;
  const crowd = useMemo(() => {
    const rows = data?.items ?? [];
    return gather(rows, demo ? lastMessage(rows) : undefined);
  }, [data, demo]);
  const total = Object.values(crowd.totals).reduce((sum, value) => sum + value, 0);
  const dark = isDark(hour);
  const bubbles = crowd.guests
    .filter((guest) => guest.tone === "waiting" && guest.note)
    .slice(0, 1)
    .map((guest) => ({ id: guest.id, text: guest.note.slice(0, 90) }));

  return (
    <section aria-labelledby="now-title" className="relative isolate">
      <ShopSceneView
        guests={crowd.guests}
        hour={hour}
        display={displayFor(shop?.niche)}
        framing={narrow ? { x: 0.1, y: 0.2, distance: 19 } : { x: 0.17, y: 0.04, distance: 13.5 }}
        bubbles={bubbles}
        label="Лавка магазина: покупатели за сутки. Стрелки поворачивают."
        hrefOf={(guest) => `/dialogs?id=${guest.id}`}
        className="h-[31rem] max-sm:pt-0 lg:h-[30rem]"
        fallback={
          <ul
            aria-label="Лавка магазина: покупатели по каналам"
            className="flex h-full flex-wrap content-end gap-2 bg-sky p-6"
          >
            {crowd.channels.map((channel) => (
              <li key={channel.key} className="rounded-full bg-paper px-3 py-1.5 text-sm">
                {channel.label} <span className="font-semibold tnum">{count(channel.count)}</span>
              </li>
            ))}
          </ul>
        }
      />
      <div
        className={cn(
          "pointer-events-none absolute inset-x-0 top-0 z-[2] px-4 pt-6 sm:px-8 sm:pt-8",
          dark ? "text-paper" : "text-ink",
        )}
      >
        <h1
          id="now-title"
          className="max-w-[11ch] text-[2.25rem] leading-[1.02] font-extrabold sm:text-[3.25rem]"
        >
          {data
            ? headline(crowd.totals.waiting, decisions, total)
            : error
              ? "Не видно, кто пишет"
              : "Смотрим, кто пишет"}
        </h1>
        <p className="mt-3 max-w-[17rem] text-sm font-medium sm:max-w-xs sm:text-base">
          {shop?.bot_paused
            ? "Бот на паузе: новые сообщения ждут менеджера."
            : total > 0
              ? "Нажмите на покупателя, чтобы открыть разговор."
              : decisions > 0
                ? "Магазин всё подготовил, осталось подтвердить."
                : "Когда покупатель напишет, он подойдёт к прилавку."}
        </p>
        {children && <div className="pointer-events-auto mt-1 text-sm">{children}</div>}
      </div>
      {error ? (
        <div className="absolute inset-x-4 bottom-4 z-[3] sm:inset-x-8">
          <LoadError error={error} retry={() => void mutate()} />
        </div>
      ) : (
        <div className="relative z-[2] -mt-9 max-w-6xl px-4 sm:px-8">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 rounded-xl bg-paper px-5 py-4 text-sm sm:flex sm:flex-wrap sm:px-7 sm:py-5">
            {LEGEND.map(({ tone, label }) => (
              <div key={tone} className="flex items-baseline gap-2.5 sm:flex-1">
                <span
                  aria-hidden
                  className={cn("size-3 shrink-0 self-center rounded-full", TONE_DOT[tone])}
                />
                <dt className="order-2 text-steel">{label}</dt>
                <dd className="display text-xl tnum">{count(crowd.totals[tone])}</dd>
              </div>
            ))}
          </dl>
        </div>
      )}
    </section>
  );
}
