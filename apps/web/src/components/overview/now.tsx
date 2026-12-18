"use client";

import useSWR from "swr";

import { buildDome, type Tone } from "@/components/dome/dome-model";
import { ShopDome } from "@/components/dome/shop-dome";
import { useSession } from "@/components/shell/session";
import { LoadError } from "@/components/ui/page";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

const LEGEND: { tone: Tone; label: string; dot: string }[] = [
  { tone: "waiting", label: "Ждут вас", dot: "bg-sun" },
  { tone: "bot", label: "Ведёт бот", dot: "bg-glow" },
  { tone: "human", label: "Ведёт менеджер", dot: "bg-paper" },
  { tone: "done", label: "Заказ выполнен", dot: "bg-teal" },
];

function headline(waiting: number, total: number): string {
  if (waiting > 0) {
    return `${count(waiting)} ${plural(waiting, "покупатель ждёт", "покупателя ждут", "покупателей ждут")} вас`;
  }
  return total > 0 ? "Бот справляется сам" : "Пока тихо";
}

export function Now() {
  const { shop } = useSession();
  const { data, error, mutate } = useSWR(
    "/conversations?now",
    () => unwrap(api.GET("/conversations", { params: { query: { limit: 100 } } })),
    { refreshInterval: 60_000 },
  );
  const dome = buildDome(data?.items ?? []);
  const total = dome.beads.length;
  const waiting = dome.totals.waiting;

  return (
    <section
      aria-labelledby="now-title"
      className="on-ink relative mb-4 grid grid-cols-1 overflow-hidden rounded-[24px] bg-night text-paper lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]"
    >
      <div
        aria-hidden
        className="aurora top-[-10rem] right-[-4rem] h-80 w-80 animate-aurora-a bg-sky/30"
      />
      <div
        aria-hidden
        className={cn(
          "aurora bottom-[-10rem] left-[-6rem] h-72 w-72 animate-aurora-b",
          waiting > 0 ? "bg-sun/20" : "bg-teal/15",
        )}
      />
      <div className="relative flex flex-col p-6 sm:p-8">
        <p className="text-sm text-paper/60">Сейчас в магазине</p>
        <h2
          id="now-title"
          className="mt-1 text-[1.75rem] leading-tight text-balance sm:text-[2.25rem]"
        >
          {data ? headline(waiting, total) : error ? "Не видно, кто пишет" : "Смотрим, кто пишет"}
        </h2>
        <p className="mt-2 max-w-sm text-sm text-paper/70">
          {shop?.bot_paused
            ? "Бот на паузе: новые сообщения ждут менеджера."
            : total > 0
              ? "Каждая точка — покупатель за последние сутки. Чем выше точка, тем ближе он к заказу."
              : "Когда покупатель напишет, он появится здесь точкой и начнёт подниматься к заказу."}
        </p>
        {error ? (
          <LoadError error={error} retry={() => void mutate()} />
        ) : (
          <dl className="mt-5 grid max-w-sm grid-cols-2 gap-x-6 gap-y-2 text-sm">
            {LEGEND.map(({ tone, label, dot }) => (
              <div key={tone} className="flex items-center gap-2">
                <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dot)} />
                <dt className="flex-1 text-paper/70">{label}</dt>
                <dd className="font-semibold tnum">{count(dome.totals[tone])}</dd>
              </div>
            ))}
          </dl>
        )}
        <p className="mt-auto pt-6 text-xs text-paper/50 max-lg:hidden">
          Потяните шаңырақ, чтобы повернуть. Нажмите на точку, чтобы увидеть покупателя.
        </p>
      </div>
      <ShopDome
        beads={dome.beads}
        sectors={dome.sectors}
        label="Шаңырақ магазина: покупатели по каналам. Стрелки поворачивают."
        hrefOf={(bead) => `/dialogs?id=${bead.id}`}
        className="h-[19rem] sm:h-[22rem] lg:h-auto lg:min-h-[23rem]"
      />
    </section>
  );
}
