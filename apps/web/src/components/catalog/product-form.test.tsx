import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/lib/api/client";

import { ProductForm } from "./product-form";

vi.mock("@/lib/api/client", () => ({
  api: { POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
  apiFetch: vi.fn(),
}));

const product: Schemas["CatalogProduct"] = {
  id: "product-1",
  name: "Белые пионы",
  sku: "P-1",
  category: "Цветы",
  description: "Букет",
  price: 5000,
  stock: 4,
  duration_min: null,
  attributes: {},
  images: [],
  image: null,
  indexed: false,
  updated_at: "2026-05-01T10:00:00Z",
};

describe("ProductForm", () => {
  const post = vi.mocked(api.POST);
  const patch = vi.mocked(api.PATCH);

  beforeEach(() => {
    post.mockReset();
    patch.mockReset();
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
  });

  it("показывает ошибки названия, цены и остатка рядом с полями", async () => {
    const user = userEvent.setup();
    render(<ProductForm onDone={vi.fn()} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText("Цена"), "10.50");
    await user.type(screen.getByLabelText("Остаток"), "-1");
    await user.click(screen.getByRole("button", { name: "Добавить товар" }));

    expect(screen.getByLabelText("Название")).toHaveAccessibleDescription(
      /Укажите название товара\./,
    );
    await waitFor(() => expect(screen.getByLabelText("Название")).toHaveFocus());
    expect(screen.getByLabelText("Цена")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Остаток")).toHaveAttribute("aria-invalid", "true");
    expect(post).not.toHaveBeenCalled();
  });

  it("создаёт товар с целой ценой и нулевым остатком", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    post.mockResolvedValue({
      data: product,
      response: new Response(null, { status: 201 }),
    } as never);
    render(<ProductForm onDone={onDone} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText("Название"), "  Белые пионы  ");
    await user.type(screen.getByLabelText("Цена"), "5 000");
    await user.type(screen.getByLabelText("Остаток"), "0");
    await user.click(screen.getByRole("button", { name: "Добавить товар" }));

    expect(post).toHaveBeenCalledWith("/products", {
      body: {
        name: "Белые пионы",
        price: 5000,
        stock: 0,
        sku: null,
        category: null,
        description: null,
      },
    });
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("у услуги вместо остатка спрашивает длительность и проверяет её", async () => {
    const user = userEvent.setup();
    patch.mockResolvedValue({
      data: { ...product, duration_min: 45 },
      response: new Response(null, { status: 200 }),
    } as never);
    render(
      <ProductForm
        product={{ ...product, duration_min: 60 }}
        service
        onDone={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.queryByLabelText("Остаток")).not.toBeInTheDocument();
    const duration = screen.getByLabelText("Длительность");
    expect(duration).toHaveValue("60");
    await user.clear(duration);
    await user.type(duration, "3");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(duration).toHaveAttribute("aria-invalid", "true");
    expect(patch).not.toHaveBeenCalled();

    await user.clear(duration);
    await user.type(duration, "45");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(patch).toHaveBeenCalledWith("/products/{product_id}", {
      params: { path: { product_id: product.id } },
      body: { duration_min: 45 },
    });
  });

  it("сохраняет ввод при конфликте артикула и показывает ошибку у поля", async () => {
    const user = userEvent.setup();
    post.mockResolvedValue({
      error: { detail: "sku_taken" },
      response: new Response(null, { status: 409 }),
    } as never);
    render(<ProductForm onDone={vi.fn()} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText("Название"), "Пионы");
    const sku = screen.getByLabelText("Артикул");
    await user.type(sku, "P-1");
    await user.click(screen.getByRole("button", { name: "Добавить товар" }));

    expect(sku).toHaveAccessibleDescription("Этот артикул уже закреплён за товаром.");
    expect(sku).toHaveValue("P-1");
    expect(screen.getByLabelText("Название")).toHaveValue("Пионы");
    await user.clear(sku);
    expect(sku).not.toHaveAttribute("aria-invalid");
  });

  it("ставит курсор в поле, даже если кадр наступил раньше разблокировки формы", async () => {
    const user = userEvent.setup();
    const nextFrame = window.requestAnimationFrame.bind(window);
    post.mockResolvedValue({
      error: { detail: "sku_taken" },
      response: new Response(null, { status: 409 }),
    } as never);
    render(<ProductForm onDone={vi.fn()} onAdded={vi.fn()} onClose={vi.fn()} />);
    await user.type(screen.getByLabelText("Название"), "Пионы");
    await user.type(screen.getByLabelText("Артикул"), "P-1");

    const frame = vi.spyOn(window, "requestAnimationFrame");
    const early = (run: FrameRequestCallback) => {
      run(0);
      return 0;
    };
    frame.mockImplementationOnce(early).mockImplementation(nextFrame);
    await user.click(screen.getByRole("button", { name: "Добавить товар" }));
    await waitFor(() => expect(screen.getByLabelText("Артикул")).toHaveFocus());

    post.mockResolvedValue({
      data: product,
      response: new Response(null, { status: 201 }),
    } as never);
    frame.mockImplementationOnce(early);
    await user.click(screen.getByRole("button", { name: "Добавить и создать ещё" }));
    await waitFor(() => expect(screen.getByLabelText("Название")).toHaveFocus());
    frame.mockRestore();
  });

  it("подставляет данные товара и отправляет только изменённые поля", async () => {
    const user = userEvent.setup();
    patch.mockResolvedValue({
      data: product,
      response: new Response(null, { status: 200 }),
    } as never);
    render(<ProductForm product={product} onDone={vi.fn()} onClose={vi.fn()} />);

    expect(screen.getByRole("dialog")).toHaveAccessibleName("Изменить товар");
    expect(screen.getByLabelText("Название")).toHaveValue("Белые пионы");
    expect(screen.getByLabelText("Цена")).toHaveValue("5\u00a0000");
    await user.clear(screen.getByLabelText("Описание"));
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(patch).toHaveBeenCalledWith("/products/{product_id}", {
      params: { path: { product_id: product.id } },
      body: { description: null },
    });
    expect(post).not.toHaveBeenCalled();
  });

  it("после «создать ещё» очищает форму, оставляет категорию и не закрывается", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const onAdded = vi.fn();
    post.mockResolvedValue({
      data: product,
      response: new Response(null, { status: 201 }),
    } as never);
    render(<ProductForm onDone={onDone} onAdded={onAdded} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText("Название"), "Тюльпаны");
    await user.type(screen.getByLabelText("Цена"), "12500");
    await user.type(screen.getByLabelText("Категория"), "Цветы");
    expect(screen.getByLabelText("Цена")).toHaveValue("12\u00a0500");
    await user.click(screen.getByRole("button", { name: "Добавить и создать ещё" }));

    expect(await screen.findByText(/«Тюльпаны» в каталоге/)).toBeInTheDocument();
    expect(screen.getByLabelText("Название")).toHaveValue("");
    expect(screen.getByLabelText("Цена")).toHaveValue("");
    expect(screen.getByLabelText("Категория")).toHaveValue("Цветы");
    await waitFor(() => expect(screen.getByLabelText("Название")).toHaveFocus());
    expect(onAdded).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });
});
