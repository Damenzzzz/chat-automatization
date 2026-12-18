"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { buildDome } from "@/components/dome/dome-model";
import { ShopDome } from "@/components/dome/shop-dome";
import { cn } from "@/lib/utils";

import { demoRows } from "./dome-demo";

const STEP_MS = 1800;
const START = 7;

const LEGEND = [
  { label: "Ведёт бот", dot: "bg-glow" },
  { label: "Нужен человек", dot: "bg-sun" },
  { label: "Отвечает менеджер", dot: "bg-paper" },
  { label: "Заказ выполнен", dot: "bg-teal" },
];

export function ShopPreview({ className }: { className?: string }) {
  const root = useRef<HTMLDivElement>(null);
  const [tick, setTick] = useState({ step: START, now: 0 });

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let timer = 0;
    const advance = () => setTick(({ step }) => ({ step: step + 1, now: Date.now() }));
    const watcher = new IntersectionObserver(([entry]) => {
      window.clearInterval(timer);
      if (entry.isIntersecting && !still) timer = window.setInterval(advance, STEP_MS);
    });
    watcher.observe(element);
    return () => {
      window.clearInterval(timer);
      watcher.disconnect();
    };
  }, []);

  const dome = useMemo(() => buildDome(demoRows(tick.step, tick.now), tick.now), [tick]);

  return (
    <div ref={root} className={cn("relative", className)}>
      <ShopDome
        beads={dome.beads}
        sectors={dome.sectors}
        label="Пример дня магазина: покупатели по каналам. Стрелки поворачивают."
        className="h-[22rem] sm:h-[28rem] lg:h-[32rem]"
      />
      <ul className="mt-2 flex flex-wrap justify-center gap-x-5 gap-y-2 text-sm text-paper/70">
        {LEGEND.map(({ label, dot }) => (
          <li key={label} className="flex items-center gap-2">
            <span aria-hidden className={cn("size-2 rounded-full", dot)} />
            {label}
          </li>
        ))}
      </ul>
    </div>
  );
}
