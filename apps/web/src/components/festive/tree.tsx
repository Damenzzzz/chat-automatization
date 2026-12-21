"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import useSWR from "swr";

import { Button } from "@/components/ui/button";
import { api } from "@/lib/api/client";
import { unwrap } from "@/lib/api/errors";
import { count, money, plural } from "@/lib/format";
import { cn } from "@/lib/utils";

import { comingYear } from "./season";
import { SLOTS, toySize } from "./tree-model";

const TOYS = ["var(--sun)", "#ff7a6b", "var(--glow)", "#ffffff"];

function Star({ lit }: { lit: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={cn(
        "absolute top-[3%] left-1/2 size-9 -translate-x-1/2 transition-colors duration-700",
        lit ? "text-sun" : "text-paper/25",
      )}
    >
      <path
        fill="currentColor"
        d="M12 1.8l3 6.5 7.1.8-5.3 4.8 1.5 7-6.3-3.6-6.3 3.6 1.5-7L1.9 9.1 9 8.3z"
      />
    </svg>
  );
}

function Fir() {
  return (
    <svg viewBox="0 0 100 100" aria-hidden className="absolute inset-0 size-full">
      <rect x="46" y="88" width="8" height="10" rx="1.5" fill="#7a5236" />
      <path d="M50 50 92 86Q50 97 8 86Z" fill="#0f6b5c" />
      <path d="M50 30 82 63Q50 73 18 63Z" fill="#128070" />
      <path d="M50 11 71 40Q50 49 29 40Z" fill="#17957f" />
    </svg>
  );
}

/** Ёлка на «Сегодня»: игрушка — выполненная заявка, звезда горит, когда новых заявок не осталось. */
export function LeadTree() {
  const { data } = useSWR(
    `/leads?status=done&limit=${SLOTS.length}`,
    () => unwrap(api.GET("/leads", { params: { query: { status: "done", limit: SLOTS.length } } })),
    { refreshInterval: 60_000 },
  );
  const [active, setActive] = useState<string | null>(null);
  const tree = useRef<HTMLDivElement>(null);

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
      aria-labelledby="tree-title"
      className="on-ink relative mb-4 grid grid-cols-1 items-center gap-x-6 overflow-hidden rounded-[16px] bg-night-2 p-6 text-paper sm:grid-cols-[minmax(0,1fr)_17rem] sm:p-8"
    >
      <div>
        <h2 id="tree-title" className="text-xl text-balance">
          {done > 0
            ? `На ёлке ${count(done)} ${plural(done, "выполненная заявка", "выполненные заявки", "выполненных заявок")}`
            : `Наряжаем ёлку к ${comingYear(new Date())} году`}
        </h2>
        <p className="mt-2 max-w-md text-sm text-paper/75">
          {done > 0
            ? "Каждая игрушка — заказ, который вы довели до конца. Чем крупнее заказ, тем больше игрушка."
            : "Отметьте первую заявку выполненной — и на ёлке появится игрушка."}
        </p>
        <p className="mt-3 text-sm">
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
        <p aria-live="polite" className="mt-4 min-h-10 text-sm text-paper/75">
          {shown && (
            <>
              <span className="font-semibold text-paper">{shown.contact_name || "Без имени"}</span>
              {shown.total_kzt === null ? "" : `, ${money(shown.total_kzt)}`}
            </>
          )}
        </p>
        <Button variant="glass" onClick={shake}>
          Потрясти ёлку
        </Button>
      </div>
      <div
        ref={tree}
        className="relative mx-auto mt-4 aspect-square w-full max-w-68 origin-bottom sm:mt-0"
      >
        <Fir />
        <Star lit={waiting === 0} />
        <ul>
          {toys.slice(0, SLOTS.length).map((lead, index) => {
            const slot = SLOTS[index];
            const size = toySize(lead.total_kzt, max);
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
                  className="group flex size-9 -translate-x-1/2 -translate-y-1.5 justify-center pt-1.5"
                >
                  <span
                    data-toy
                    className="block origin-top rounded-full shadow-[inset_-3px_-4px_6px_rgb(5_11_26/0.35)] transition-transform group-hover:scale-125"
                    style={{ width: size, height: size, background: TOYS[index % TOYS.length] }}
                  />
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
