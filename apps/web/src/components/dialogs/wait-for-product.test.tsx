import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { WaitForProduct } from "./wait-for-product";

const session = vi.hoisted(() => ({ demo: false }));

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("@/components/shell/session", () => ({
  useSession: () => ({ me: { demo: session.demo } }),
}));

function product(id: string, name: string, stock: number | null) {
  return {
    id,
    name,
    sku: null,
    category: null,
    description: null,
    attributes: {},
    images: [],
    price: 1000,
    stock,
    duration_min: null,
    indexed: true,
    updated_at: "2026-12-01T00:00:00Z",
  };
}

function ok(data: unknown) {
  return { data, response: new Response(null, { status: 200 }) } as never;
}

function renderButton() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <WaitForProduct customerId="c-1" />
    </SWRConfig>,
  );
}

describe("WaitForProduct", () => {
  beforeEach(() => {
    session.demo = false;
    vi.mocked(api.POST).mockReset();
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve(
        ok(
          path === "/chains"
            ? [{ kind: "back_in_stock", enabled: false }]
            : {
                total: 2,
                items: [product("p-1", "Розы «Эквадор»", 0), product("p-2", "Тюльпаны", 5)],
                waiting: {},
              },
        ),
      )) as never);
  });

  it("предлагает только товары без остатка и ставит покупателя в ожидание", async () => {
    const user = userEvent.setup();
    vi.mocked(api.POST).mockResolvedValue(ok({ id: "w-1" }));
    renderButton();

    await user.click(screen.getByRole("button", { name: "Сообщить о поступлении" }));
    const list = await screen.findByRole("list", { name: "Товары без остатка" });
    expect(within(list).getAllByRole("button")).toHaveLength(1);
    await waitFor(() =>
      expect(screen.getByRole("searchbox", { name: "Какой товар ждёт покупатель" })).toHaveFocus(),
    );

    await user.click(within(list).getByRole("button", { name: "Розы «Эквадор»" }));
    expect(api.POST).toHaveBeenCalledWith("/products/{product_id}/waits", {
      params: { path: { product_id: "p-1" } },
      body: { customer_id: "c-1" },
    });
    expect(await screen.findByText(/Покупатель ждёт «Розы «Эквадор»»/)).toBeInTheDocument();
    expect(screen.getByText(/Цепочка «Товар снова в наличии» выключена/)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Сообщить о поступлении" })).toHaveFocus(),
    );
  });

  it("показывает ошибку, если покупатель уже ждёт товар", async () => {
    const user = userEvent.setup();
    vi.mocked(api.POST).mockResolvedValue({
      error: { detail: "already_waiting" },
      response: new Response(null, { status: 409 }),
    } as never);
    renderButton();

    await user.click(screen.getByRole("button", { name: "Сообщить о поступлении" }));
    await user.click(await screen.findByRole("button", { name: "Розы «Эквадор»" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("уже ждёт товар");
  });

  it("в демо кнопки нет", () => {
    session.demo = true;
    renderButton();
    expect(screen.queryByRole("button", { name: "Сообщить о поступлении" })).toBeNull();
  });
});
