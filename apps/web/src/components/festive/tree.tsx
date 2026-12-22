"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, money, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

import { comingYear } from "./season";
import { SLOTS, toySize } from "./tree-model";

/** Игрушки — цвета лавки: солнце, гранат орнамента, небо, войлок. */
const TOYS = ["var(--sun)", "var(--alert)", "var(--sky)", "var(--paper)"];

function Star({ lit }: { lit: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={cn(
        "absolute top-[1%] left-1/2 size-8 -translate-x-1/2 transition-colors duration-700 motion-reduce:transition-none",
        lit ? "text-sun" : "text-haze",
      )}
    >
      <path
        fill="currentColor"
        d="M12 1.8l3 6.5 7.1.8-5.3 4.8 1.5 7-6.3-3.6-6.3 3.6 1.5-7L1.9 9.1 9 8.3z"
      />
      <path fill="#000" fillOpacity={lit ? 0.12 : 0.06} d="M12 1.8l3 6.5 7.1.8-5.3 4.8L12 17.5z" />
    </svg>
  );
}

/** Ель гранями, как юрта в 3D: у каждого яруса светлая и тёмная сторона. */
function Fir() {
  const tiers = [
    { top: 10, base: 40, half: 20 },
    { top: 28, base: 62, half: 30 },
    { top: 48, base: 86, half: 41 },
  ];
  return (
    <svg viewBox="0 0 100 100" aria-hidden className="absolute inset-0 size-full">
      <path d="M8 97 30 90h40l22 7Z" fill="var(--haze)" />
      <path d="M30 90h40l22 7H50Z" fill="var(--line)" />
      <path d="M46 84h8v9h-8Z" fill="#7a5236" />
      <path d="M50 84h4v9h-4Z" fill="#5e3f2a" />
      {tiers.map(({ top, base, half }, index) => (
        <g key={top}>
          <path
            d={`M50 ${top} L${50 - half} ${base} L50 ${base - 3}Z`}
            fill={["#1fa58c", "#17957f", "#128070"][index]}
          />
          <path
            d={`M50 ${top} L${50 + half} ${base} L50 ${base - 3}Z`}
            fill={["#13806d", "#0f6b5c", "#0c5a4d"][index]}
          />
        </g>
      ))}
    </svg>
  );
}

/** Ёлка на «Сегодня»: игрушка — выполненная заявка, звезда горит, когда новых заявок не осталось. */
export function LeadTree({ className }: { className?: string }) {
  const { data } = useSWR(
    `/leads?status=done&limit=${SLOTS.length}`,
    () => unwrap(api.GET("/leads", { params: { query: { status: "done", limit: SLOTS.length } } })),
    { refreshInterval: 60_000 },
  );
  const [active, setActive] = useState<string | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  const titleId = useId();

  if (!data) return null;
  const toys = data.items;
  const waiting = data.counts.new ?? 0;
  const done = data.counts.done ?? toys.length;
  const max = Math.max(0, ...toys.map((lead) => lead.total_kzt ?? 0));
  const shown = toys.find((lead) => lead.id === active);

  function shake() {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    tree.current?.animate(
      [0, -3, 3, -2, 2, 0].map((angle) => ({ transform: `rotate(${angle}deg)` })),
      { duration: 700, easing: "ease-in-out" },
    );
    tree.current?.querySelectorAll("[data-toy]").forEach((toy, index) =>
      toy.animate(
        [0, 18, -14, 9, -5, 0].map((angle) => ({ transform: `rotate(${angle}deg)` })),
        { duration: 1500, delay: (index % 5) * 60, easing: "ease-in-out" },
      ),
    );
  }

  return (
    <section
      aria-labelledby={titleId}
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_8.5rem] items-start gap-x-4 gap-y-3 panel p-5 sm:grid-cols-[minmax(0,1fr)_11rem] lg:grid-cols-1",
        className,
      )}
    >
      <div className="min-w-0 lg:order-2">
        <h2 id={titleId} className="text-lg text-balance">
          {done > 0
            ? `На ёлке ${count(done)} ${plural(done, "выполненная заявка", "выполненные заявки", "выполненных заявок")}`
            : `Наряжаем ёлку к ${comingYear(new Date())} году`}
        </h2>
        <p className="mt-1.5 text-sm text-steel">
          {done > 0
            ? "Каждая игрушка — заказ, который вы довели до конца. Чем крупнее заказ, тем больше игрушка."
            : "Отметьте первую заявку выполненной — и на ёлке появится игрушка."}
        </p>
        <p className="mt-2 text-sm">
          {waiting > 0 ? (
            <>
              Звезда загорится, когда вы разберёте{" "}
              <Link href="/leads?status=new" className="font-semibold underline underline-offset-2">
                {count(waiting)} {plural(waiting, "новую заявку", "новые заявки", "новых заявок")}
              </Link>
              .
            </>
          ) : (
            "Новых заявок не осталось — звезда горит."
          )}
        </p>
        <p aria-live="polite" className="mt-2 min-h-5 text-sm text-steel">
          {shown && (
            <>
              <span className="font-semibold text-ink">{shown.contact_name || "Без имени"}</span>
              {shown.total_kzt === null ? "" : `, ${money(shown.total_kzt)}`}
            </>
          )}
        </p>
        {toys.length > 0 && (
          <Button variant="ghost" className="mt-1 -ml-3" onClick={shake}>
            Потрясти ёлку
          </Button>
        )}
      </div>
      <div
        ref={tree}
        className="relative mx-auto aspect-square w-full max-w-52 origin-bottom lg:order-1"
      >
        <Fir />
        <Star lit={waiting === 0} />
        <ul>
          {toys.slice(0, SLOTS.length).map((lead, index) => {
            const slot = SLOTS[index];
            const size = toySize(lead.total_kzt, max) * 0.8;
            const label = [
              lead.contact_name || "Без имени",
              lead.total_kzt === null ? null : money(lead.total_kzt),
            ]
              .filter(Boolean)
              .join(", ");
            return (
              <li
                key={lead.id}
                className="absolute"
                style={{ left: `${slot.x}%`, top: `${slot.y}%` }}
              >
                <Link
                  href={lead.conversation_id ? `/dialogs?id=${lead.conversation_id}` : "/leads"}
                  aria-label={`Выполненная заявка: ${label}`}
                  onPointerEnter={() => setActive(lead.id)}
                  onPointerLeave={() => setActive(null)}
                  onFocus={() => setActive(lead.id)}
                  onBlur={() => setActive(null)}
                  className="group flex size-8 -translate-x-1/2 -translate-y-1 flex-col items-center"
                >
                  <span aria-hidden className="h-1.5 w-px bg-ink/40" />
                  <span
                    data-toy
                    className="relative block origin-top rounded-full ring-1 ring-ink/15 transition-transform group-hover:scale-125 motion-reduce:transition-none motion-reduce:group-hover:scale-100"
                    style={{ width: size, height: size, background: TOYS[index % TOYS.length] }}
                  >
                    <span className="absolute top-[22%] left-[24%] size-[22%] rounded-full bg-paper/70" />
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
