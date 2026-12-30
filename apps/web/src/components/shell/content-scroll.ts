import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

const PAGE = 0.85;
/** Сколько ждать, пока страница дорастёт до прежнего места. */
const PATIENCE = 1500;

type Entry = { key?: string; url?: string | null };
type WithNavigation = Window & { navigation?: EventTarget & { currentEntry?: Entry | null } };

function pathOf(entry: Entry | null | undefined): string | null {
  return entry?.url ? new URL(entry.url).pathname : null;
}

/** Номер записи в истории браузера. Старые браузеры его не дают — там место помнит адрес. */
function entryKey(): string | null {
  return (window as WithNavigation).navigation?.currentEntry?.key ?? null;
}

/** Куда прокрутить по клавише; `null` — клавиша не про прокрутку. */
export function keyTarget(
  key: string,
  { scrollTop, clientHeight, scrollHeight }: Element,
): number | null {
  if (key === "PageDown") return scrollTop + clientHeight * PAGE;
  if (key === "PageUp") return scrollTop - clientHeight * PAGE;
  if (key === "Home") return 0;
  if (key === "End") return scrollHeight;
  return null;
}

/**
 * На компьютере содержимое листается внутри рамки, а не вместе с окном, поэтому браузер сам не
 * помнит место. «Назад» и «Вперёд» возвращают на прежнее, новая страница открывается с начала.
 */
export function useContentScroll(): RefObject<HTMLDivElement | null> {
  const box = useRef<HTMLDivElement>(null);
  const places = useRef(new Map<string, number>());
  const entry = useRef<string | null>(null);
  const travelled = useRef(false);
  const pathname = usePathname();

  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const off = new AbortController();
    window.addEventListener("popstate", () => void (travelled.current = true), {
      capture: true,
      signal: off.signal,
    });
    element.addEventListener(
      "scroll",
      () => {
        if (entry.current) places.current.set(entry.current, element.scrollTop);
      },
      { passive: true, signal: off.signal },
    );
    // Карточка по ссылке (`?id=`) — новая запись истории на том же месте страницы: без этого
    // «Назад» с другой страницы открывал бы список с начала.
    const { navigation } = window as WithNavigation;
    navigation?.addEventListener?.(
      "currententrychange",
      (event) => {
        const now = navigation.currentEntry;
        const { from } = event as Event & { from?: Entry };
        // При «Назад» Next переписывает запись раньше, чем покажет её страницу: это не наш случай.
        if (!entry.current || from?.key !== entry.current) return;
        if (!now?.key || !pathOf(now) || pathOf(from) !== pathOf(now)) return;
        entry.current = now.key;
        places.current.set(now.key, element.scrollTop);
      },
      { signal: off.signal },
    );
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
        const focused = document.activeElement;
        if (focused && focused !== document.body && !focused.closest("nav, #content:focus")) return;
        if (element.scrollHeight <= element.clientHeight) return;
        const top = keyTarget(event.key, element);
        if (top === null) return;
        event.preventDefault();
        element.scrollTo({ top, behavior: "smooth" });
      },
      { signal: off.signal },
    );
    return () => off.abort();
  }, []);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const first = entry.current === null;
    const key = entryKey();
    const saved = places.current.get(key ?? pathname);
    const back = key ? saved !== undefined : travelled.current;
    travelled.current = false;
    // Next записывает новую страницу в историю позже: пока это не так, место не запоминаем.
    entry.current = "";
    if (first) return;
    const top = (back && saved) || 0;
    element.scrollTop = top;
    if (!back) {
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (!calm) {
        element
          .querySelector("#content")
          ?.animate?.([{ opacity: 0.35 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
      }
    }
    if (Math.abs(element.scrollTop - top) < 2) return;

    const content = element.querySelector("#content");
    const grow = new ResizeObserver(() => {
      element.scrollTop = top;
      if (Math.abs(element.scrollTop - top) < 2) stop();
    });
    const stop = () => {
      grow.disconnect();
      window.clearTimeout(timer);
      element.removeEventListener("wheel", stop);
    };
    const timer = window.setTimeout(stop, PATIENCE);
    if (content) grow.observe(content);
    element.addEventListener("wheel", stop, { passive: true });
    return stop;
  }, [pathname]);

  useEffect(() => {
    entry.current = entryKey() ?? pathname;
  }, [pathname]);

  return box;
}
