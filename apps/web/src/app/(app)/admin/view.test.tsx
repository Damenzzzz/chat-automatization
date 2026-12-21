import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { beforeEach, expect, it, vi } from "vitest";

import { useSession } from "@/components/shell/session";
import { api } from "@/lib/api/client";

import { AdminView } from "./view";

const { replace, search } = vi.hoisted(() => ({
  replace: vi.fn(),
  search: { value: "" },
}));

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PUT: vi.fn() },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  useSearchParams: () => new URLSearchParams(search.value),
}));
vi.mock("@/components/shell/session", () => ({ useSession: vi.fn() }));

const get = vi.mocked(api.GET);

function adminSession(): ReturnType<typeof useSession> {
  return {
    me: {
      user_id: "adm-1",
      tenant_id: "satushy",
      tenant_name: "Satushy",
      role: "admin",
      impersonated_by: null,
      demo: false,
    },
    shop: undefined,
    isOwner: false,
    isAdmin: true,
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
  search.value = "";
  vi.mocked(useSession).mockReturnValue(adminSession());
});

it("открывает вкладку Сводка по умолчанию и переключает вкладки через ?tab=", async () => {
  get.mockImplementation(async (path: string) => {
    if (path === "/admin/summary") {
      return {
        data: {
          days: 30,
          date_from: "2026-11-23",
          date_to: "2026-12-22",
          timezone: "Asia/Almaty",
          kzt_per_usd: "500.0000",
          tenants: { total: 0, active: 0, onboarding: 0, suspended: 0, new: 0, active_7d: 0 },
          current: {
            new_tenants: 0,
            topups_kzt: 0,
            charged_kzt: 0,
            cost_usd: "0",
            cost_kzt: 0,
            margin_kzt: 0,
            margin_usd: "0",
            dialogs: 0,
            bot_replies: 0,
            leads: 0,
          },
          previous: {
            new_tenants: 0,
            topups_kzt: 0,
            charged_kzt: 0,
            cost_usd: "0",
            cost_kzt: 0,
            margin_kzt: 0,
            margin_usd: "0",
            dialogs: 0,
            bot_replies: 0,
            leads: 0,
          },
          daily: [],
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
    if (path === "/admin/pricing") {
      return {
        data: { markup: "3", kzt_per_usd: "454", model_prices: {} },
        response: new Response(),
      } as never;
    }
    return { data: {}, response: new Response() } as never;
  });

  const user = userEvent.setup();
  render(<AdminView />, { wrapper: withCache });

  expect(screen.getByRole("tab", { name: "Сводка" })).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByText("Подключённых магазинов пока нет")).toBeVisible();

  await user.click(screen.getByRole("tab", { name: "Система" }));
  expect(replace).toHaveBeenCalledWith("/admin?tab=system", { scroll: false });

  await user.click(screen.getByRole("tab", { name: "Цены" }));
  expect(replace).toHaveBeenCalledWith("/admin?tab=pricing", { scroll: false });

  await user.click(screen.getByRole("tab", { name: "Магазины" }));
  expect(replace).toHaveBeenCalledWith("/admin?tab=tenants", { scroll: false });

  await user.click(screen.getByRole("tab", { name: "Сводка" }));
  expect(replace).toHaveBeenCalledWith("/admin", { scroll: false });
});

it("открывает нужную вкладку по параметру ?tab=pricing", async () => {
  search.value = "tab=pricing";
  get.mockResolvedValueOnce({
    data: { markup: "3", kzt_per_usd: "454", model_prices: {} },
    response: new Response(),
  } as never);

  render(<AdminView />, { wrapper: withCache });

  expect(screen.getByRole("tab", { name: "Цены" })).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByText("Тарификация и себестоимость")).toBeVisible();
});
