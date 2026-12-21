import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { beforeEach, expect, it, vi } from "vitest";

import { useSession } from "@/components/shell/session";
import { api, type Schemas } from "@/lib/api/client";
import { money as format } from "@/lib/format";

import { TenantUsage } from "./tenant-usage";
import { AdminView } from "./view";

// Testing Library сводит неразрывные пробелы к обычным.
const money = (value: number) => format(value).replace(/\s/g, " ");

const { replace, search } = vi.hoisted(() => ({
  replace: vi.fn(),
  search: { value: "tab=tenants" },
}));

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  useSearchParams: () => new URLSearchParams(search.value),
}));
vi.mock("@/components/shell/session", () => ({ useSession: vi.fn() }));
vi.mock("@/components/ui/modal", () => ({
  Modal: ({ title, children }: { title: string; children: ReactNode }) => (
    <div role="dialog" aria-label={title}>
      {children}
    </div>
  ),
}));

const shop: Schemas["AdminTenantOut"] = {
  id: "shop-1",
  name: "Цветы",
  status: "active",
  created_at: "2026-11-01T00:00:00Z",
  balance_kzt: 320,
  last_topup_at: null,
  spent_30d_kzt: 99,
};
const daily = {
  paid_replies: 2,
  charged_kzt: 99,
  bot_replies: 3,
  uncharged_replies: 1,
  cost_usd: "0.041200",
  tokens_in: 400,
  tokens_out: 30,
  cached_tokens: 10,
  model_calls: 3,
};
const usage: Schemas["AdminTenantUsageOut"] = {
  date_from: "2026-11-14",
  date_to: "2026-12-13",
  timezone: "Asia/Almaty",
  items: [{ ...daily, day: "2026-12-13" }],
  total: {
    ...daily,
    cost_kzt: 21,
    margin_kzt: 78,
    margin_pct: "78.78",
    average_reply_kzt: 49,
    uncharged_pct: "33.33",
  },
};
const get = vi.mocked(api.GET);

function session(role: "owner" | "admin"): ReturnType<typeof useSession> {
  return {
    me: {
      user_id: "user-1",
      tenant_id: "shop-1",
      tenant_name: shop.name,
      role,
      impersonated_by: null,
      demo: false,
    },
    shop: undefined,
    isOwner: true,
    isAdmin: role === "admin",
    error: null,
    retry: vi.fn(),
    refresh: vi.fn(),
  };
}

function withCache({ children }: { children: ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      {children}
    </SWRConfig>
  );
}

beforeEach(() => {
  get.mockReset();
  replace.mockReset();
  search.value = "tab=tenants";
});

it("открывает маржу выбранного магазина и показывает итоги и дни", async () => {
  vi.mocked(useSession).mockReturnValue(session("admin"));
  get.mockResolvedValueOnce({
    data: { items: [shop], next_offset: null },
    response: new Response(),
  } as never);
  get.mockResolvedValueOnce({ data: usage, response: new Response() } as never);
  const user = userEvent.setup();
  render(<AdminView />, { wrapper: withCache });

  await user.click(await screen.findByRole("button", { name: "Цветы" }));

  const modal = within(screen.getByRole("dialog", { name: "Расход и маржа · Цветы" }));
  await waitFor(() =>
    expect(get).toHaveBeenLastCalledWith("/admin/tenants/{tenant_id}/usage", {
      params: { path: { tenant_id: shop.id }, query: { days: 30 } },
    }),
  );
  expect(await modal.findByText(money(78))).toBeVisible();
  expect(modal.getByText("78,78 %")).toBeVisible();
  expect(modal.getByText(money(21))).toBeVisible();
  expect(modal.getByText(money(49))).toBeVisible();
  expect(modal.getByText("33,33 %")).toBeVisible();
  const table = within(modal.getByRole("table", { name: "Расход и списания по дням" }));
  expect(table.getByRole("rowheader")).toHaveTextContent("13 дек.");
  expect(table.getByRole("cell", { name: format(99) })).toBeVisible();
  expect(table.getByRole("cell", { name: "0,041200" })).toBeVisible();
});

it("не запрашивает отчёт для владельца", async () => {
  vi.mocked(useSession).mockReturnValue(session("owner"));
  render(<AdminView />, { wrapper: withCache });

  await waitFor(() => expect(replace).toHaveBeenCalledWith("/overview"));
  expect(get).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Расход и маржа" })).not.toBeInTheDocument();
});

it("показывает загрузку до получения отчёта", () => {
  get.mockImplementationOnce(() => new Promise(() => {}));
  render(<TenantUsage tenantId={shop.id} />, { wrapper: withCache });

  expect(screen.getByRole("status")).toHaveTextContent("Загружаем расход и маржу");
});

it("показывает пустое состояние без таблицы", async () => {
  get.mockResolvedValueOnce({ data: { ...usage, items: [] }, response: new Response() } as never);
  render(<TenantUsage tenantId={shop.id} />, { wrapper: withCache });

  expect(await screen.findByText("За последние 30 дней ответов и списаний нет")).toBeVisible();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
});

it("показывает ошибку и повторяет запрос", async () => {
  get.mockResolvedValueOnce({
    error: { detail: "tenant_not_found" },
    response: new Response(null, { status: 404 }),
  } as never);
  get.mockResolvedValueOnce({ data: usage, response: new Response() } as never);
  const user = userEvent.setup();
  render(<TenantUsage tenantId={shop.id} />, { wrapper: withCache });

  expect(await screen.findByText("Магазин не найден. Обновите список.")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
  expect(await screen.findByRole("table", { name: "Расход и списания по дням" })).toBeVisible();
  expect(get).toHaveBeenCalledTimes(2);
});
