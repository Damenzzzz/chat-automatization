"use client";

import { useEffect } from "react";
import { useSWRConfig } from "swr";

import { api } from "@/lib/api/client";

const RECONNECT_MS = 3000;
const MAX_RECONNECT_MS = 30_000;

type Change = { leads: boolean; conversations?: string[]; missed?: boolean };

/**
 * Живые события кабинета. Поток один на браузер: по HTTP/1.1 он занимает соединение, и с шестой
 * вкладкой кабинет перестал бы отвечать. Поток держит одна вкладка и пересказывает остальным
 * вкладкам того же магазина: после входа в другой магазин старый поток о нём не знает.
 */
export function InboxStream({ shop }: { shop: string }) {
  const { mutate } = useSWRConfig();

  useEffect(() => {
    const name = `satushy:inbox:${shop}`;
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let reconnecting = false;
    let delay = RECONNECT_MS;
    let wasOpen = false;
    let queued = false;
    let resign: (() => void) | null = null;
    const quit = new AbortController();
    const tabs = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(name);

    function apply({ leads, conversations = [], missed = false }: Change) {
      if (conversations.length > 0 || missed) {
        const changed = new Set(conversations.map((id) => `/conversations/${id}`));
        void mutate(
          (key) =>
            typeof key === "string" &&
            (key.startsWith(missed ? "/conversations" : "/conversations?") ||
              changed.has(key) ||
              key.startsWith("/customers") ||
              key.startsWith("/chains")),
        );
      }
      if (leads || missed) {
        void mutate(
          (key) =>
            typeof key === "string" &&
            (key.startsWith("/leads") || key.startsWith("/customers") || key.startsWith("/chains")),
        );
      }
    }

    function tell(change: Change) {
      apply(change);
      tabs?.postMessage(change);
    }

    /** Встать в очередь на поток; без Web Locks у каждой вкладки свой. */
    function lead() {
      if (!navigator.locks) return connect();
      if (queued || stopped) return;
      queued = true;
      const hold = (waited: boolean) =>
        new Promise<void>((resolve) => {
          if (stopped) return resolve();
          resign = resolve;
          if (!waited && !wasOpen) return connect();
          // Поток был раньше, здесь или в другой вкладке: сессия могла истечь, события — пройти мимо.
          wasOpen = true;
          void checkAndConnect(true);
        });
      navigator.locks
        .request(name, { ifAvailable: true }, async (lock) => {
          if (lock) await hold(false);
          return lock !== null;
        })
        .then((had) => {
          if (!had) return navigator.locks.request(name, { signal: quit.signal }, () => hold(true));
        })
        .catch(() => {})
        .finally(() => {
          queued = false;
          resign = null;
        });
    }

    function clearTimer() {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    }

    async function checkAndConnect(hiddenToo = false) {
      if (stopped || source || reconnecting || !navigator.onLine) return;
      // Скрытая вкладка не переподключается: уступает поток той, что на экране.
      if (document.hidden && !hiddenToo) return resign?.();
      reconnecting = true;
      try {
        await api.GET("/me");
      } catch {
        // Если сеть ещё не поднялась, следующее подключение пойдёт с увеличенной паузой.
      } finally {
        reconnecting = false;
      }
      if (!stopped && (hiddenToo || !document.hidden) && navigator.onLine) connect();
    }

    function connect() {
      if (stopped || source) return;
      source = new EventSource("/api/conversations/stream");
      source.addEventListener("open", () => {
        delay = RECONNECT_MS;
        // Пока связи не было, события прошли мимо.
        if (wasOpen) tell({ leads: true, missed: true });
        wasOpen = true;
      });
      source.addEventListener("change", (event) => {
        delay = RECONNECT_MS;
        tell(JSON.parse((event as MessageEvent<string>).data) as Change);
      });
      source.onerror = () => {
        source?.close();
        source = null;
        if (document.hidden) return resign?.();
        if (!navigator.onLine) return;
        const wait = delay;
        delay = Math.min(delay * 2, MAX_RECONNECT_MS);
        clearTimer();
        timer = setTimeout(() => {
          timer = undefined;
          void checkAndConnect();
        }, wait);
      };
    }

    function reconnectIfNeeded() {
      if (stopped || source || timer !== undefined || reconnecting) return;
      if (document.hidden || !navigator.onLine) return;
      delay = RECONNECT_MS;
      if (navigator.locks && !resign) lead();
      else void checkAndConnect();
    }

    function onVisibility() {
      if (!document.hidden) reconnectIfNeeded();
    }

    if (tabs) tabs.onmessage = (event: MessageEvent<Change>) => apply(event.data);
    lead();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", reconnectIfNeeded);
    return () => {
      stopped = true;
      quit.abort();
      resign?.();
      tabs?.close();
      clearTimer();
      source?.close();
      source = null;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", reconnectIfNeeded);
    };
  }, [mutate, shop]);

  return null;
}
