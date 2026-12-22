import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/lib/api/client";

import { ProductsView } from "./view";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    PATCH: vi.fn(),
    POST: vi.fn(),
  },
  apiFetch: vi.fn(),
}));

vi.mock("@/lib/niches", () => ({
  isServiceNiche: () => false,
  useNiches: () => ({ niches: [], titles: [] }),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

const session = vi.hoisted(() => ({ role: "owner", demo: false }));

vi.mock("@/components/shell/session", () => ({
  useSession: () => ({
    me: { user_id: "u-1", role: session.role, demo: session.demo },
    isOwner: session.role === "owner",
  }),
}));

const product: Schemas["CatalogProduct"] = {
  id: "p-1",
  name: "Раушан гүлі",
  sku: "R-1",
  category: "Гүлдер",
  description: null,
  attributes: {},
  images: [],
  price: 12000,
  stock: 4,
  duration_min: null,
  indexed: true,
  updated_at: "2026-05-01T10:00:00Z",
};

function catalog(items: Schemas["CatalogProduct"][]) {
  return {
    data: { total: items.length, items },
    response: new Response(null, { status: 200 }),
  } as never;
}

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
    vi.mocked(api.POST).mockReset();
    session.role = "owner";
    session.demo = false;
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
  });

  it("показывает ошибку запроса и возвращает фокус на кнопку редактирования после отмены", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValueOnce({
      error: { detail: "internal" },
      response: new Response(null, { status: 500 }),
    } as never);

    renderProducts();
    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");

    getMock.mockResolvedValueOnce(catalog([product]));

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
    getMock.mockResolvedValueOnce(catalog([product]));

    renderProducts();
    expect(await screen.findByText("Раушан гүлі")).toBeInTheDocument();
    expect(screen.queryByText("Файл Excel или CSV")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Загрузить файл" }));
    expect(await screen.findByText("Файл Excel или CSV")).toBeInTheDocument();
  });

  it("даёт скачать каталог, только когда в нём есть товары", async () => {
    getMock.mockResolvedValueOnce(catalog([product]));
    const { unmount } = renderProducts();

    const link = await screen.findByRole("link", { name: "Скачать CSV" });
    expect(link).toHaveAttribute("href", "/api/products/export");
    expect(link).toHaveAttribute("download");
    unmount();

    getMock.mockResolvedValueOnce(catalog([]));
    renderProducts();
    await screen.findByRole("button", { name: "Добавить вручную" });
    expect(screen.queryByRole("link", { name: "Скачать CSV" })).toBeNull();
  });

  it("показывает два пути для пустого каталога и обновляет список после создания", async () => {
    const user = userEvent.setup();
    const pending = { ...product, indexed: false };
    getMock.mockResolvedValueOnce(catalog([])).mockResolvedValue(catalog([pending]));
    vi.mocked(api.POST).mockResolvedValue({
      data: pending,
      response: new Response(null, { status: 201 }),
    } as never);
    renderProducts();

    const add = await screen.findByRole("button", { name: "Добавить вручную" });
    expect(screen.getByRole("button", { name: "Загрузить файл" })).toBeInTheDocument();
    await user.click(add);
    const dialog = await screen.findByRole("dialog", { name: "Новый товар" });
    await user.type(within(dialog).getByLabelText("Название"), product.name);
    await user.click(within(dialog).getByRole("button", { name: "Добавить товар" }));

    expect(await screen.findByText(product.name)).toBeInTheDocument();
    expect(screen.getByText("Бот скоро начнёт его находить")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Добавить товар" })).toHaveFocus();
  });

  it("открывает полную правку товара и возвращает фокус после закрытия", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValue(catalog([product]));
    renderProducts();

    const edit = await screen.findByRole("button", { name: `Изменить товар: ${product.name}` });
    await user.click(edit);
    const dialog = await screen.findByRole("dialog", { name: "Изменить товар" });
    expect(within(dialog).getByLabelText("Артикул")).toHaveValue(product.sku);
    await user.click(within(dialog).getByRole("button", { name: "Отмена" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(edit).toHaveFocus();
  });

  it.each([
    ["manager", false],
    ["owner", true],
  ])("скрывает ручные действия для роли %s с демо %s", async (role, demo) => {
    session.role = role;
    session.demo = demo;
    getMock.mockResolvedValue(catalog([product]));
    renderProducts();

    expect(await screen.findByText(product.name)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Добавить товар" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Изменить товар:/ })).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^Изменить цену и остаток:/ }),
    ).not.toBeInTheDocument();
  });
});
