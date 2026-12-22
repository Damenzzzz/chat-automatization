import { useSyncExternalStore } from "react";

let niche = "";
const listeners = new Set<() => void>();

/** Сфера, выбранная при регистрации: лавка рядом с формой сразу кладёт её товар. */
export function showNiche(value: string) {
  niche = value;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useShownNiche(): string {
  return useSyncExternalStore(
    subscribe,
    () => niche,
    () => "",
  );
}
