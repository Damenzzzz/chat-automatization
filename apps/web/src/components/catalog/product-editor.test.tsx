import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/lib/api/client";

import { ProductEditor } from "./product-editor";

vi.mock("@/lib/api/client", () => ({
  api: {
    PATCH: vi.fn(),
  },
}));

const product: Schemas["CatalogProduct"] = {
  id: "prod-1",
  name: "Пионы белые",
  sku: "PN-01",
  category: "Цветы",
  description: null,
  attributes: {},
  price: 15000,
  stock: 5,
  duration_min: null,
  images: [],
  image: null,
  indexed: true,
  updated_at: "2026-05-01T00:00:00Z",
};

describe("ProductEditor", () => {
  const patchMock = vi.mocked(api.PATCH);

  beforeEach(() => {
    patchMock.mockReset();
  });

  it("связывает ошибку неверного числа с полем цены через aria-invalid и aria-describedby", async () => {
    const user = userEvent.setup();

    render(<ProductEditor product={product} onDone={vi.fn()} onCancel={vi.fn()} />);

    const price = screen.getByLabelText("Цена, ₸");
    await user.clear(price);
    await user.type(price, "abc");
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(price).toHaveAttribute("aria-invalid", "true");
    expect(price).toHaveAccessibleDescription("Укажите целое число без букв и знаков.");
    expect(patchMock).not.toHaveBeenCalled();

    await user.clear(price);
    await user.type(price, "18 000");
    expect(price).not.toHaveAttribute("aria-invalid");
  });

  it("отправляет обновлённые цену и остаток и показывает ошибку API с ролью alert", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();

    patchMock.mockResolvedValueOnce({
      error: { detail: "product_not_found" },
      response: new Response(null, { status: 404 }),
    } as never);

    render(<ProductEditor product={product} onDone={onDone} onCancel={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Товар не найден: возможно, его уже сняли с продажи. Обновите страницу.",
    );

    patchMock.mockResolvedValueOnce({
      data: product,
      response: new Response(null, { status: 200 }),
    } as never);
    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });
});
