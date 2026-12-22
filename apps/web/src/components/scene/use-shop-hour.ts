"use client";

import { useSyncExternalStore } from "react";

export const SHOP_TIMEZONE = "Asia/Almaty";

export function hourIn(timezone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return value("hour") + value("minute") / 60;
}

function subscribe(update: () => void) {
  const timer = setInterval(update, 60_000);
  return () => clearInterval(timer);
}

/** Час суток по часам магазина с долями; на сервере — `null`. */
export function useShopHour(timezone?: string | null): number | null {
  return useSyncExternalStore(
    subscribe,
    () => {
      try {
        return hourIn(timezone || SHOP_TIMEZONE, new Date());
      } catch {
        return hourIn(SHOP_TIMEZONE, new Date());
      }
    },
    () => null,
  );
}
