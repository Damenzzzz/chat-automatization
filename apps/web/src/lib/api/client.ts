import createClient from "openapi-fetch";

import type { components, paths } from "./schema";

export type Schemas = components["schemas"];

/** `denied` — сессии больше нет; `unavailable` — ответа нет, выгонять из кабинета рано. */
export type Refreshed = "ok" | "denied" | "unavailable";

let refreshing: Promise<Refreshed> | null = null;

async function askRefresh(): Promise<Refreshed> {
  try {
    const response = await fetch("/auth/refresh", { method: "POST" });
    if (response.ok) return "ok";
    return response.status >= 500 || response.status === 429 ? "unavailable" : "denied";
  } catch {
    return "unavailable";
  }
}

// Refresh-токен одноразовый: вкладки обновляют сессию по очереди, иначе вторая разлогинит обе.
async function refreshInTurn(): Promise<Refreshed> {
  if (!navigator.locks) return askRefresh();
  return navigator.locks.request("satushy:refresh", askRefresh);
}

export function refreshSession(): Promise<Refreshed> {
  refreshing ??= refreshInTurn().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

export function goToLogin() {
  const next = window.location.pathname + window.location.search;
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- нужна полная перезагрузка: сбросить сессию
  window.location.href = `/login?expired=1&next=${encodeURIComponent(next)}`;
}

export async function apiFetch(request: Request): Promise<Response> {
  const retry = request.clone();
  const response = await fetch(request);
  if (response.status !== 401) return response;
  const refreshed = await refreshSession();
  if (refreshed === "ok") return fetch(retry);
  if (refreshed === "unavailable") throw new TypeError("Сессия не обновилась: нет связи");
  goToLogin();
  return response;
}

export const api = createClient<paths>({ baseUrl: "/api", fetch: apiFetch });

export const authApi = createClient<paths>({ baseUrl: "" });
