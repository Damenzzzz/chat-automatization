"use client";

import { useSyncExternalStore } from "react";

/** Как выглядит небо под шапкой: цвет текста часа и ушла ли сцена под белый лист. */
export type DayLook = { tone: "ink" | "paper"; sheet: boolean };

const START: DayLook = { tone: "ink", sheet: false };
let look = START;
const listeners = new Set<() => void>();

export function setDayLook(next: DayLook) {
  if (next.tone === look.tone && next.sheet === look.sheet) return;
  look = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useDayLook(): DayLook {
  return useSyncExternalStore(
    subscribe,
    () => look,
    () => START,
  );
}
