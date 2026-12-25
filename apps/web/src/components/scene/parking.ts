import type { ShopScene } from "./shop-scene";

type Slot = { current: Pick<ShopScene, "setPaused" | "dispose"> | null };

const LINGER = 5 * 60_000;

let parked: { slot: Slot; timer: number } | null = null;

function drop() {
  if (!parked) return;
  window.clearTimeout(parked.timer);
  parked.slot.current?.dispose();
  parked.slot.current = null;
  parked = null;
}

/**
 * Со страницы ушли: сцену не разбираем сразу, чтобы возврат на «Сегодня» не ждал её сборки.
 * Живёт одна такая сцена и не дольше пяти минут.
 */
export function park(slot: Slot) {
  if (!slot.current) return;
  slot.current.setPaused(true);
  if (parked?.slot !== slot) drop();
  else window.clearTimeout(parked.timer);
  parked = { slot, timer: window.setTimeout(drop, LINGER) };
}

/** `true` — сцена на месте, собирать заново не нужно. */
export function unpark(slot: Slot): boolean {
  if (!slot.current || parked?.slot !== slot) return false;
  window.clearTimeout(parked.timer);
  parked = null;
  return true;
}
