import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { beforeEach, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/lib/api/client";

import { TenantsTab } from "./tenants-tab";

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

const shop: Schemas["AdminTenantOut"] = {
  id: "shop-1",
  name: "Цветы",
  status: "active",
  created_at: "2026-11-01T00:00:00Z",
  balance_kzt: 1500,
  last_topup_at: null,
  spent_30d_kzt: 200,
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
});

it("оставляет в строке Пополнить, Войти как владелец и Ещё, а нажатие по названию открывает расход", async () => {
  get.mockImplementation(async (path: string) => {
    if (path === "/admin/tenants") {
      return { data: { items: [shop], next_offset: null }, response: new Response() } as never;
    }
    return {
      data: {
        date_from: "2026-11-23",
        date_to: "2026-12-22",
        timezone: "Asia/Almaty",
        items: [],
        total: {
          paid_replies: 0,
          charged_kzt: 0,
          bot_replies: 0,
          uncharged_replies: 0,
          cost_usd: "0",
          tokens_in: 0,
          tokens_out: 0,
          cached_tokens: 0,
          model_calls: 0,
          cost_kzt: 0,
          margin_kzt: 0,
          margin_pct: null,
          average_reply_kzt: null,
          uncharged_pct: null,
        },
      },
      response: new Response(),
    } as never;
  });

  const user = userEvent.setup();
  render(<TenantsTab />, { wrapper: withCache });

  const nameButton = await screen.findByRole("button", { name: "Цветы" });
  expect(screen.getByRole("button", { name: "Пополнить" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Войти как владелец" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Ещё" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Журнал" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Заблокировать" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Расход и маржа" })).not.toBeInTheDocument();

  await user.click(nameButton);
  expect(await screen.findByRole("dialog", { name: "Расход и маржа · Цветы" })).toBeVisible();
});

it("управляет меню Ещё с клавиатуры, закрывает по Escape и возвращает фокус", async () => {
  get.mockResolvedValue({
    data: { items: [shop], next_offset: null },
    response: new Response(),
  } as never);

  const user = userEvent.setup();
  render(<TenantsTab />, { wrapper: withCache });

  const moreButton = await screen.findByRole("button", { name: "Ещё" });
  await user.click(moreButton);

  const menu = screen.getByRole("menu", { name: "Действия для «Цветы»" });
  const items = within(menu).getAllByRole("menuitem");
  expect(items.map((el) => el.textContent)).toEqual(["Расход и маржа", "Журнал", "Заблокировать"]);
  expect(items[0]).toHaveFocus();

  await user.keyboard("{ArrowDown}");
  expect(items[1]).toHaveFocus();

  await user.keyboard("{ArrowUp}");
  expect(items[0]).toHaveFocus();

  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  expect(moreButton).toHaveFocus();
});

it("показывает загрузку, ошибку с повтором и пустое состояние", async () => {
  get.mockResolvedValueOnce({
    error: { detail: "boom" },
    response: new Response(null, { status: 500 }),
  } as never);
  get.mockResolvedValueOnce({
    data: { items: [], next_offset: null },
    response: new Response(),
  } as never);

  const user = userEvent.setup();
  render(<TenantsTab />, { wrapper: withCache });

  expect(
    await screen.findByText("Сервер не ответил. Попробуйте ещё раз через минуту."),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
  expect(await screen.findByText("Магазинов пока нет")).toBeVisible();
});
