import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { beforeEach, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/lib/api/client";
import { money } from "@/lib/format";

import { formatPeriodDelta, SummaryTab } from "./summary-tab";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn() },
}));
vi.mock("@/components/ui/modal", () => ({
  Modal: ({ title, children }: { title: string; children: ReactNode }) => (
    <div role="dialog" aria-label={title}>
      {children}
    </div>
  ),
}));

const get = vi.mocked(api.GET);
const textOf = (value: string) => value.replace(/\u00a0/g, " ");

function withCache({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      {children}
    </SWRConfig>
  );
}

const summaryPayload: Schemas["AdminSummaryOut"] = {
  days: 30,
  date_from: "2026-11-23",
  date_to: "2026-12-22",
  timezone: "Asia/Almaty",
  kzt_per_usd: "500.0000",
  tenants: { total: 10, active: 7, onboarding: 2, suspended: 1, new: 3, active_7d: 5 },
  current: {
    new_tenants: 3,
    topups_kzt: 100_000,
    charged_kzt: 56_000,
    cost_usd: "20.000000",
    cost_kzt: 10_000,
    margin_kzt: 46_000,
    margin_usd: "92.000000",
    dialogs: 120,
    bot_replies: 400,
    leads: 30,
  },
  previous: {
    new_tenants: 0,
    topups_kzt: 80_000,
    charged_kzt: 50_000,
    cost_usd: "10.000000",
    cost_kzt: 5_000,
    margin_kzt: 45_000,
    margin_usd: "90.000000",
    dialogs: 100,
    bot_replies: 300,
    leads: 20,
  },
  daily: [
    {
      day: "2026-12-21",
      topups_kzt: 0,
      charged_kzt: 20_000,
      cost_usd: "8.000000",
      cost_kzt: 4_000,
      margin_kzt: 16_000,
      dialogs: 40,
      bot_replies: 120,
      leads: 10,
    },
    {
      day: "2026-12-22",
      topups_kzt: 50_000,
      charged_kzt: 36_000,
      cost_usd: "12.000000",
      cost_kzt: 6_000,
      margin_kzt: 30_000,
      dialogs: 80,
      bot_replies: 280,
      leads: 20,
    },
  ],
};

const attentionPayload: Schemas["AdminAttentionOut"] = {
  items: [
    {
      tenant_id: "shop-empty",
      name: "Магазин Пустой",
      status: "active",
      balance_kzt: 0,
      reasons: ["balance_empty"],
      last_message_at: null,
      created_at: "2026-12-01T00:00:00Z",
    },
    {
      tenant_id: "shop-err",
      name: "Магазин Ошибка",
      status: "active",
      balance_kzt: 12_000,
      reasons: ["channel_error"],
      last_message_at: null,
      created_at: "2026-12-02T00:00:00Z",
    },
  ],
};

const auditPayload: Schemas["AdminAuditPageOut"] = {
  items: [
    {
      id: "aud-1",
      created_at: "2026-12-22T10:00:00Z",
      tenant_id: "shop-empty",
      tenant_name: "Магазин Пустой",
      actor_id: "adm-1",
      actor_name: "Айгерим",
      actor_email: "admin@satushy.kz",
      action: "billing.topup",
      details: { amount_kzt: 10_000 },
    },
  ],
  next_before: null,
};

beforeEach(() => {
  get.mockReset();
});

it("форматирует сравнение с прошлым периодом", () => {
  expect(formatPeriodDelta(56, 50, 30)).toBe("+12 % к прошлым 30 дням");
  expect(formatPeriodDelta(40, 50, 7)).toBe("-20 % к прошлым 7 дням");
  expect(formatPeriodDelta(50, -100, 30)).toBe("+150 % к прошлым 30 дням");
  expect(formatPeriodDelta(10, 0, 30)).toBe("нет данных за прошлый период");
});

it("показывает 4 числа, график, список внимания и действия, переключает период", async () => {
  get.mockImplementation(async (path: string) => {
    if (path === "/admin/summary") {
      return { data: summaryPayload, response: new Response() } as never;
    }
    if (path === "/admin/attention") {
      return { data: attentionPayload, response: new Response() } as never;
    }
    if (path === "/admin/audit") {
      return { data: auditPayload, response: new Response() } as never;
    }
    throw new Error(`unexpected GET ${path}`);
  });

  const user = userEvent.setup();
  render(<SummaryTab />, { wrapper: withCache });

  expect(await screen.findByText(textOf(money(56_000)))).toBeVisible();
  expect(screen.getByText("+12 % к прошлым 30 дням")).toBeVisible();
  expect(screen.getByText(textOf(money(10_000)))).toBeVisible();
  expect(screen.getByText(textOf(money(46_000)))).toBeVisible();
  expect(screen.getByText(/новых: 3/)).toBeVisible();

  const chart = screen.getByRole("img", { name: /Списания и себестоимость по дням/ });
  expect(chart).toBeVisible();
  const table = within(screen.getByRole("table"));
  expect(table.getByText(textOf(money(20_000)))).toBeInTheDocument();

  expect(screen.getByText("Баланс закончился")).toBeVisible();
  expect(screen.getByText("Ошибка подключения канала")).toBeVisible();
  expect(screen.getByRole("button", { name: "Пополнить" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Войти как владелец" })).toBeVisible();

  expect(screen.getByText("Пополнение баланса")).toBeVisible();
  expect(screen.getByText(/Айгерим/)).toBeVisible();

  await user.click(screen.getByRole("button", { name: "7 дней" }));
  await waitFor(() =>
    expect(get).toHaveBeenCalledWith("/admin/summary", { params: { query: { days: 7 } } }),
  );
});

it("показывает ошибки с повтором и пустое состояние", async () => {
  let failSummary = true;
  get.mockImplementation(async (path: string) => {
    if (path === "/admin/summary") {
      if (failSummary) {
        return {
          error: { detail: "boom" },
          response: new Response(null, { status: 500 }),
        } as never;
      }
      return {
        data: {
          ...summaryPayload,
          tenants: { total: 0, active: 0, onboarding: 0, suspended: 0, new: 0, active_7d: 0 },
        },
        response: new Response(),
      } as never;
    }
    if (path === "/admin/attention") {
      return { data: { items: [] }, response: new Response() } as never;
    }
    if (path === "/admin/audit") {
      return { data: { items: [], next_before: null }, response: new Response() } as never;
    }
    throw new Error(`unexpected GET ${path}`);
  });

  const user = userEvent.setup();
  render(<SummaryTab />, { wrapper: withCache });

  expect(
    await screen.findByText("Сервер не ответил. Попробуйте ещё раз через минуту."),
  ).toBeVisible();
  expect(screen.getByText("Магазинов с проблемами нет")).toBeVisible();
  expect(screen.getByText("Действий пока нет")).toBeVisible();

  failSummary = false;
  await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
  expect(await screen.findByText("Подключённых магазинов пока нет")).toBeVisible();
});
