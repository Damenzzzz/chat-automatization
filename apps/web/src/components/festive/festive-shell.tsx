"use client";

import { Snowflake } from "lucide-react";

import { cn } from "@/lib/utils";

import { Garland } from "./garland";
import { setFestive, useFestive, useSeason } from "./season";
import { Snow } from "./snow";

/** Снег и гирлянда поверх тёмной поверхности; вне сезона и в выключенном режиме — ничего. */
export function FestiveLayer({
  garland = false,
  bulbs,
  density,
  className,
}: {
  garland?: boolean;
  bulbs?: number;
  density?: number;
  className?: string;
}) {
  if (!useFestive()) return null;
  return (
    <div aria-hidden className={cn("pointer-events-none absolute inset-0", className)}>
      <Snow density={density} />
      {garland && <Garland count={bulbs} />}
    </div>
  );
}

/** Кнопка видна только в сезон. */
export function FestiveToggle({ className }: { className?: string }) {
  const season = useSeason();
  const on = useFestive();
  if (!season) return null;
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label="Новогодний режим"
      title={on ? "Выключить новогодний режим" : "Включить новогодний режим"}
      onClick={() => setFestive(!on)}
      className={cn(
        "flex size-11 shrink-0 items-center justify-center rounded-md hover:bg-white/10",
        on ? "text-glow" : "text-paper/50",
        className,
      )}
    >
      <Snowflake className="size-5" aria-hidden />
    </button>
  );
}
