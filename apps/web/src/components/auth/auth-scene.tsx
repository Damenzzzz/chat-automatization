"use client";

import { useSyncExternalStore } from "react";

import { isDark } from "@/components/scene/daylight";
import type { ShopGuest } from "@/components/scene/guests";
import { displayFor } from "@/components/scene/layout";
import { ShopSceneView } from "@/components/scene/shop-scene-view";
import { useShopHour } from "@/components/scene/use-shop-hour";
import { cn } from "@/lib/utils";

import { useShownNiche } from "./scene-niche";

const GUESTS: ShopGuest[] = [
  { id: "aigerim", tone: "bot", name: "Айгерим", note: "", channel: "WhatsApp", status: "с ботом" },
  { id: "dana", tone: "bot", name: "Дана", note: "", channel: "Instagram", status: "с ботом" },
  { id: "arman", tone: "waiting", name: "Арман", note: "", channel: "Telegram", status: "ждёт" },
  { id: "saule", tone: "done", name: "Сауле", note: "", channel: "Сайт", status: "с заказом" },
];

const BUBBLES = [
  { id: "aigerim", text: "Ақ пион бар ма? Ертеңге керек" },
  { id: "seller", text: "Иә, бар. Ертең қай уақытқа жеткізейік?" },
];
const GREETING = [{ id: "seller", text: "Сәлеметсіз бе! Чем помочь?" }];

const WIDE = "(min-width: 1024px)";

function subscribe(update: () => void) {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", update);
  return () => query.removeEventListener("change", update);
}

/** Лавка на экранах входа: час — по Алматы, покупатели — пример, а не данные. */
export function AuthScene({ className }: { className?: string }) {
  const hour = useShopHour();
  const niche = useShownNiche();
  const dark = hour !== null && isDark(hour);
  const wide = useSyncExternalStore(
    subscribe,
    () => window.matchMedia(WIDE).matches,
    () => false,
  );
  return (
    <div className={cn("relative overflow-hidden", className)}>
      {hour !== null && (
        <ShopSceneView
          guests={GUESTS}
          hour={hour}
          display={niche ? displayFor(niche) : "flowers"}
          bubbles={wide ? (niche ? GREETING : BUBBLES) : []}
          framing={wide ? { x: 0.1, y: -0.06, distance: 19 } : { x: 0, y: 0.08, distance: 17 }}
          label="Лавка-юрта: продавец отвечает покупателям. Стрелки поворачивают."
          className="absolute inset-0"
          fallback={<div className="absolute inset-0 bg-sky" />}
        />
      )}
      <p
        className={cn(
          "display pointer-events-none absolute top-8 left-8 hidden max-w-md text-[2.5rem] leading-[1.05] lg:block xl:text-[3.25rem]",
          dark ? "text-paper" : "text-ink",
        )}
      >
        {dark ? "Магазин закрыт, продавец на месте" : "Продавец отвечает, пока вы заняты"}
      </p>
    </div>
  );
}
