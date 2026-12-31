import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/lib/api/client";
import { nav } from "@/test/navigation";

import { ProductsView } from "./view";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    PATCH: vi.fn(),
    POST: vi.fn(),
    DELETE: vi.fn(),
  },
  apiFetch: vi.fn(),
}));

// Карточка таблицы ходит за своими данными, у неё свои тесты.
vi.mock("@/components/catalog/sheet-sync", () => ({ SheetSync: () => null }));

vi.mock("@/lib/niches", () => ({
  isServiceNiche: () => false,
  useNiches: () => ({ niches: [], titles: [] }),
}));

vi.mock("next/navigation", async () =>
  (await import("@/test/navigation")).navigationModule("/products"),
);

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
  image: null,
  price: 12000,
  stock: 4,
  duration_min: null,
  indexed: true,
  updated_at: "2026-05-01T10:00:00Z",
};

function catalog(items: Schemas["CatalogProduct"][], waiting: Record<string, number> = {}) {
  return {
    data: { total: items.length, items, waiting },
    response: new Response(null, { status: 200 }),
  } as never;
}

function waits(items: Schemas["WaitOut"][]) {
  return { data: items, response: new Response(null, { status: 200 }) } as never;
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
    nav.reset();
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
    getMock.mockImplementation(((path: string) =>
      Promise.resolve(path === "/products" ? catalog([product]) : waits([]))) as never);
    renderProducts();

    const edit = await screen.findByRole("button", { name: `Изменить товар: ${product.name}` });
    await user.click(edit);
    const dialog = await screen.findByRole("dialog", { name: "Изменить товар" });
    expect(within(dialog).getByLabelText("Артикул")).toHaveValue(product.sku);
    await user.click(within(dialog).getByRole("button", { name: "Отмена" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(edit).toHaveFocus();
  });

  it("показывает, сколько покупателей ждут товар, и убирает ждущего в правке", async () => {
    const user = userEvent.setup();
    const empty = { ...product, stock: 0 };
    const wait: Schemas["WaitOut"] = {
      id: "w-1",
      product_id: product.id,
      customer: { id: "c-1", name: "Айгерим", channel: "whatsapp" },
      status: "active",
      created_at: "2026-12-20T10:00:00Z",
      notified_at: null,
    };
    let list = [wait, { ...wait, id: "w-2", status: "cancelled" }];
    getMock.mockImplementation(((path: string) =>
      Promise.resolve(
        path === "/products" ? catalog([empty], { [product.id]: 3 }) : waits(list),
      )) as never);
    vi.mocked(api.DELETE).mockImplementation((() => {
      list = [];
      return Promise.resolve({ data: undefined, response: new Response(null, { status: 204 }) });
    }) as never);
    renderProducts();

    expect(await screen.findByText("Ждут поступления: 3")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: `Изменить товар: ${product.name}` }));
    const dialog = await screen.findByRole("dialog", { name: "Изменить товар" });
    const section = await within(dialog).findByRole("region", { name: "Ждут поступления" });
    expect(within(section).getAllByRole("listitem")).toHaveLength(1);
    expect(within(section).getByRole("link", { name: "Айгерим" })).toHaveAttribute(
      "href",
      "/customers?id=c-1",
    );
    await user.click(within(section).getByRole("button", { name: "Убрать из ожидающих: Айгерим" }));

    expect(api.DELETE).toHaveBeenCalledWith("/products/waits/{wait_id}", {
      params: { path: { wait_id: "w-1" } },
    });
    expect(await within(section).findByText(/Никто не ждёт/)).toBeInTheDocument();
  });

  it("показывает товары без цены и остатка и фильтрует по ним", async () => {
    const user = userEvent.setup();
    const noPrice = { ...product, id: "p-2", name: "Қызғалдақ", price: null };
    const noStock = { ...product, id: "p-3", name: "Лилия", stock: null };
    getMock.mockResolvedValue(catalog([product, noPrice, noStock]));
    renderProducts();

    const list = await screen.findByRole("list", { name: "Товары каталога" });
    expect(within(list).getByText("Нет цены")).toBeInTheDocument();
    expect(within(list).getByText("Остаток не указан")).toBeInTheDocument();
    const filters = screen.getByRole("group", { name: "Какие товары показать" });
    await user.click(within(filters).getByRole("button", { name: /Без цены/ }));

    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    expect(within(list).getByText("Қызғалдақ")).toBeInTheDocument();
  });

  it("показывает у услуги длительность и не требует остаток", async () => {
    getMock.mockResolvedValue(
      catalog([{ ...product, name: "Стрижка", stock: null, duration_min: 60 }]),
    );
    renderProducts();
    expect(await screen.findByText("60 мин")).toBeInTheDocument();
    expect(screen.queryByText(/Остаток не указан/)).toBeNull();
  });

  it("открывает правку остатка нажатием на остаток и закрывает по Esc", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValue(catalog([product]));
    renderProducts();

    const stock = await screen.findByRole("button", { name: `Изменить остаток: ${product.name}` });
    await user.click(stock);
    expect(screen.getByLabelText("Цена, ₸")).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByLabelText("Цена, ₸")).not.toBeInTheDocument();
    expect(stock).toHaveFocus();
  });

  it("догружает весь каталог страницами по 100", async () => {
    const first = Array.from({ length: 100 }, (_, i) => ({ ...product, id: `a-${i}` }));
    getMock
      .mockResolvedValueOnce({
        data: { total: 101, items: first },
        response: new Response(null, { status: 200 }),
      } as never)
      .mockResolvedValueOnce({
        data: { total: 101, items: [{ ...product, id: "last", name: "Последний", price: null }] },
        response: new Response(null, { status: 200 }),
      } as never);
    renderProducts();

    const filters = await screen.findByRole("group", { name: "Какие товары показать" });
    expect(within(filters).getByRole("button", { name: /Без цены/ })).toHaveTextContent("1");
    expect(getMock).toHaveBeenLastCalledWith("/products", {
      params: { query: { q: undefined, offset: 100, limit: 100 } },
    });
    expect(screen.getByRole("button", { name: "Показать ещё 50" })).toBeInTheDocument();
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

  it("открывает товар по ссылке, а по устаревшей ссылке говорит, что его нет", async () => {
    const user = userEvent.setup();
    const linked = { ...product, id: "7a1b2c3d-0000-4000-8000-000000000001" };
    nav.reset(`id=${linked.id}`);
    getMock.mockImplementation((path) => {
      if (path === "/products/{product_id}") {
        return Promise.resolve({
          data: linked,
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      return catalog([product]);
    });

    const view = renderProducts();
    const panel = await screen.findByRole("region", { name: "Раушан гүлі" });
    expect(within(panel).getByText("12 000 ₸")).toBeInTheDocument();
    expect(within(panel).getByText("4 шт.")).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "Изменить" })).toBeInTheDocument();
    await user.click(within(panel).getByRole("button", { name: "Закрыть товар" }));
    expect(nav.replace).toHaveBeenCalledWith("/products", { scroll: false });
    expect(screen.queryByRole("region", { name: "Раушан гүлі" })).toBeNull();
    view.unmount();

    nav.reset(`id=${linked.id}`);
    getMock.mockImplementation((path) => {
      if (path === "/products/{product_id}") {
        return Promise.resolve({
          error: { detail: "product_not_found" },
          response: new Response(null, { status: 404 }),
        }) as never;
      }
      return catalog([product]);
    });
    renderProducts();
    expect(await screen.findByText("Такого товара нет")).toBeInTheDocument();
  });

  it("ссылка на загрузку файла срабатывает и во второй раз", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValue(catalog([product]));
    renderProducts();
    await screen.findByText("Раушан гүлі");

    act(() => nav.set("import=1"));
    expect(await screen.findByText("Файл Excel или CSV")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Скрыть загрузку" }));
    expect(screen.queryByText("Файл Excel или CSV")).toBeNull();
    expect(nav.search).toBe("");

    act(() => nav.set("import=1"));
    expect(await screen.findByText("Файл Excel или CSV")).toBeInTheDocument();
  });
});
