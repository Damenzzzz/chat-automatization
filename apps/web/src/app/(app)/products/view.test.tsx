import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { ProductsView } from "./view";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    PATCH: vi.fn(),
  },
  apiFetch: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/components/shell/session", () => ({
  useSession: () => ({
    me: { user_id: "u-1", role: "owner", demo: false },
    isOwner: true,
  }),
}));

function renderProducts() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <ProductsView />
    </SWRConfig>,
  );
}

describe("ProductsView", () => {
  const getMock = vi.mocked(api.GET);

  beforeEach(() => {
    getMock.mockReset();
  });

  it("показывает ошибку запроса и возвращает фокус на кнопку редактирования после отмены", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValueOnce({
      error: { detail: "internal" },
      response: new Response(null, { status: 500 }),
    } as never);

    renderProducts();
    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");

    getMock.mockResolvedValueOnce({
      data: {
        total: 1,
        items: [
          {
            id: "p-1",
            name: "Раушан гүлі",
            sku: "R-1",
            category: "Гүлдер",
            price: 12000,
            stock: 4,
            indexed: true,
          },
        ],
      },
      response: new Response(null, { status: 200 }),
    } as never);

    await user.click(screen.getByRole("button", { name: "Попробовать снова" }));

    const editButton = await screen.findByRole("button", {
      name: "Изменить цену и остаток: Раушан гүлі",
    });
    expect(screen.getByLabelText("Поиск по названию или артикулу")).toHaveClass("text-base");

    await user.click(editButton);
    expect(screen.getByLabelText("Цена, ₸")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Отмена" }));
    expect(
      screen.getByRole("button", { name: "Изменить цену и остаток: Раушан гүлі" }),
    ).toHaveFocus();
  });

  it("подгружает форму импорта каталога только по нажатию кнопки", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValueOnce({
      data: {
        total: 1,
        items: [
          {
            id: "p-1",
            name: "Раушан гүлі",
            sku: "R-1",
            category: "Гүлдер",
            price: 12000,
            stock: 4,
            indexed: true,
          },
        ],
      },
      response: new Response(null, { status: 200 }),
    } as never);

    renderProducts();
    expect(await screen.findByText("Раушан гүлі")).toBeInTheDocument();
    expect(screen.queryByText("Файл Excel или CSV")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Загрузить файл" }));
    expect(await screen.findByText("Файл Excel или CSV")).toBeInTheDocument();
  });
});
