"use client";

import { useEffect } from "react";
import { useSWRConfig } from "swr";

import { api } from "@/lib/api/client";

const RECONNECT_MS = 3000;
const MAX_RECONNECT_MS = 30_000;

export function InboxStream() {
  const { mutate } = useSWRConfig();

  useEffect(() => {
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let reconnecting = false;
    let delay = RECONNECT_MS;

    function clearTimer() {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
    }

    async function checkAndConnect() {
      if (stopped || source || reconnecting || document.hidden || !navigator.onLine) return;
      reconnecting = true;
      try {
        await api.GET("/me");
      } catch {
        // Если сеть ещё не поднялась, следующее подключение пойдёт с увеличенной паузой.
      } finally {
        reconnecting = false;
      }
      if (!stopped && !document.hidden && navigator.onLine) connect();
    }

    function connect() {
      if (stopped || source) return;
      source = new EventSource("/api/conversations/stream");
      source.addEventListener("open", () => {
        delay = RECONNECT_MS;
      });
      source.addEventListener("change", (event) => {
        delay = RECONNECT_MS;
        const { leads, conversations = [] } = JSON.parse((event as MessageEvent<string>).data) as {
          leads: boolean;
          conversations?: string[];
        };
        if (conversations.length > 0) {
          const changed = new Set(conversations.map((id) => `/conversations/${id}`));
          void mutate(
            (key) =>
              typeof key === "string" &&
              (key.startsWith("/conversations?") ||
                changed.has(key) ||
                key.startsWith("/customers") ||
                key.startsWith("/chains")),
          );
        }
        if (leads) {
          void mutate(
            (key) =>
              typeof key === "string" &&
              (key.startsWith("/leads") ||
                key.startsWith("/customers") ||
                key.startsWith("/chains")),
          );
        }
      });
      source.onerror = () => {
        source?.close();
        source = null;
        if (document.hidden || !navigator.onLine) return;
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
      void checkAndConnect();
    }

    function onVisibility() {
      if (!document.hidden) reconnectIfNeeded();
    }

    connect();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", reconnectIfNeeded);
    return () => {
      stopped = true;
      clearTimer();
      source?.close();
      source = null;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", reconnectIfNeeded);
    };
  }, [mutate]);

  return null;
}
