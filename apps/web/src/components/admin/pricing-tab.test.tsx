import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { SWRConfig } from "swr";
import { beforeEach, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/lib/api/client";

import { PricingTab } from "./pricing-tab";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), PUT: vi.fn() },
}));

const get = vi.mocked(api.GET);
const put = vi.mocked(api.PUT);

const pricing: Schemas["PricingOut"] = {
  markup: "3.000",
  kzt_per_usd: "454.0000",
  model_prices: {
    "gemini-3.5-flash-lite": { input_per_m: "0.30", output_per_m: "2.50" },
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
  put.mockReset();
});

it("проверяет поля и сохраняет новые цены", async () => {
  get.mockResolvedValueOnce({ data: pricing, response: new Response() } as never);
  put.mockResolvedValueOnce({
    data: { ...pricing, markup: "3.5", kzt_per_usd: "500" },
    response: new Response(),
  } as never);

  const user = userEvent.setup();
  render(<PricingTab />, { wrapper: withCache });

  const markupInput = await screen.findByLabelText(/Наценка/);
  const rateInput = screen.getByLabelText(/Курс тенге к доллару/);
  expect(screen.getByText(/Во сколько раз цена ответа/)).toBeVisible();

  await user.clear(markupInput);
  await user.type(markupInput, "2");
  await user.click(screen.getByRole("button", { name: "Сохранить цены" }));

  expect(screen.getByText("Укажите наценку не меньше 3.")).toBeVisible();
  expect(markupInput).toHaveAttribute("aria-invalid", "true");
  expect(put).not.toHaveBeenCalled();

  await user.clear(markupInput);
  await user.type(markupInput, "3.5");
  await user.clear(rateInput);
  await user.type(rateInput, "500");
  await user.click(screen.getByRole("button", { name: "Сохранить цены" }));

  await waitFor(() =>
    expect(put).toHaveBeenCalledWith("/admin/pricing", {
      body: {
        markup: "3.5",
        kzt_per_usd: "500",
        model_prices: {
          "gemini-3.5-flash-lite": { input_per_m: "0.30", output_per_m: "2.50" },
        },
      },
    }),
  );
  expect(await screen.findByText("Настройки цен сохранены.")).toBeVisible();
});

it("показывает ошибку загрузки и повторяет запрос", async () => {
  get.mockResolvedValueOnce({
    error: { detail: "boom" },
    response: new Response(null, { status: 500 }),
  } as never);
  get.mockResolvedValueOnce({ data: pricing, response: new Response() } as never);

  const user = userEvent.setup();
  render(<PricingTab />, { wrapper: withCache });

  expect(
    await screen.findByText("Сервер не ответил. Попробуйте ещё раз через минуту."),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
  expect(await screen.findByLabelText(/Наценка/)).toHaveValue(3);
});
