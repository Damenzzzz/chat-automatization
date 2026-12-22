import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/lib/api/client";

import { SystemTab } from "./system-tab";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn() },
}));

const get = vi.mocked(api.GET);

const payloadOk: Schemas["AdminSystemOut"] = {
  checked_at_ms: Date.UTC(2026, 11, 22, 10, 0, 0),
  postgres: { ok: true, latency_ms: 4, db_size_bytes: 10_485_760, migration_version: "0027" },
  redis: { ok: true, latency_ms: 2, used_memory_bytes: 2_097_152 },
  arq: { ok: true, queued: 1, oldest_age_seconds: 12, worker_alive: true },
  ml: {
    ok: false,
    status: "unavailable",
    embedder: null,
    reranker: null,
    asr: null,
  },
  config: {
    gemini: true,
    fernet: true,
    smtp: false,
    sentry: false,
    s3: true,
  },
};

function withCache({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      {children}
    </SWRConfig>
  );
}

beforeEach(() => {
  get.mockReset();
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => "visible",
  });
});

afterEach(() => {
  vi.useRealTimers();
});

it("показывает статусы работает, не работает и не настроено с подсказками", async () => {
  get.mockResolvedValueOnce({ data: payloadOk, response: new Response() } as never);
  render(<SystemTab />, { wrapper: withCache });

  expect(await screen.findByText("PostgreSQL")).toBeVisible();
  expect(screen.getByText(/миграция 0027/)).toBeVisible();
  expect(screen.getAllByText("работает").length).toBeGreaterThanOrEqual(4);
  expect(screen.getByText("не работает")).toBeVisible();
  expect(screen.getAllByText("не настроено")).toHaveLength(2);
  expect(screen.getByText(/Проверьте службу ML и адрес ML_URL/)).toBeVisible();
  expect(screen.getByText(/Укажите SMTP_HOST/)).toBeVisible();
});

it("обновляется раз в 30 секунд только когда вкладка видима", async () => {
  vi.useFakeTimers();
  let visibility = "visible";
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });

  get.mockResolvedValue({ data: payloadOk, response: new Response() } as never);
  render(<SystemTab />, { wrapper: withCache });

  await act(async () => {
    await Promise.resolve();
  });
  expect(get).toHaveBeenCalledTimes(1);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(get).toHaveBeenCalledTimes(2);

  visibility = "hidden";
  fireEvent(document, new Event("visibilitychange"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(get).toHaveBeenCalledTimes(2);

  visibility = "visible";
  fireEvent(document, new Event("visibilitychange"));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  const onResume = get.mock.calls.length;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(get).toHaveBeenCalledTimes(onResume + 1);
});

it("показывает ошибку и повторяет запрос", async () => {
  get.mockResolvedValueOnce({
    error: { detail: "boom" },
    response: new Response(null, { status: 500 }),
  } as never);
  get.mockResolvedValueOnce({ data: payloadOk, response: new Response() } as never);

  const user = userEvent.setup();
  render(<SystemTab />, { wrapper: withCache });

  expect(
    await screen.findByText("Сервер не ответил. Попробуйте ещё раз через минуту."),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
  expect(await screen.findByText("PostgreSQL")).toBeVisible();
});
