"use client";

import { useSyncExternalStore } from "react";

const KEY = "satushy:festive";
const CHANGED = "satushy:festive-changed";

/** Новогодний режим включается сам с 10 декабря по 14 января. */
export function isSeason(date: Date): boolean {
  const month = date.getMonth();
  const day = date.getDate();
  return (month === 11 && day >= 10) || (month === 0 && day <= 14);
}

/** Год, который встречаем или уже встретили в этот сезон. */
export function comingYear(date: Date): number {
  return date.getMonth() === 0 ? date.getFullYear() : date.getFullYear() + 1;
}

export function resolveFestive(stored: string | null, date: Date): boolean {
  if (!isSeason(date)) return false;
  return stored !== "off";
}

function read(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

function subscribe(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(CHANGED, notify);
  return () => {
    window.removeEventListener("storage", notify);
    window.removeEventListener(CHANGED, notify);
  };
}

export function useSeason(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => isSeason(new Date()),
    () => false,
  );
}

/** На сервере и до гидратации режим выключен, поэтому разметка не расходится. */
export function useFestive(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => resolveFestive(read(), new Date()),
    () => false,
  );
}

export function setFestive(on: boolean) {
  try {
    window.localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    return;
  }
  window.dispatchEvent(new Event(CHANGED));
}
