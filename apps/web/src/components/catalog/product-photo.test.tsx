import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, apiFetch, type Schemas } from "@/lib/api/client";

import { ProductForm } from "./product-form";
import { ProductRow } from "./product-list";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
  apiFetch: vi.fn(),
}));

const rose: Schemas["CatalogProduct"] = {
  id: "p-1",
  name: "101 красная роза",
  sku: "R-101",
  category: "Розы",
  description: null,
  price: 89000,
  stock: 3,
  duration_min: null,
  attributes: {},
  images: [],
  image: null,
  indexed: true,
  updated_at: "2026-12-31T10:00:00Z",
};
const OWN = "/products/p-1/photo?v=abc";
const file = new File(["roza"], "roza.jpg", { type: "image/jpeg" });
const ok = (data: unknown) => ({ data, response: new Response() }) as never;
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

/** Адреса и методы запросов с файлом. */
const uploads = () =>
  vi.mocked(apiFetch).mock.calls.map(([request]) => {
    const { url, init } = request as unknown as { url: string; init: RequestInit };
    return `${init.method} ${url}`;
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal(
    "Request",
    class {
      constructor(
        public url: string,
        public init: RequestInit,
      ) {}
    },
  );
  URL.createObjectURL = vi.fn(() => "blob:roza");
  URL.revokeObjectURL = vi.fn();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  vi.mocked(api.GET).mockResolvedValue(ok([]));
});

afterEach(() => vi.unstubAllGlobals());

describe("Фото товара", () => {
  it("новый товар сохраняется вместе с фото", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    vi.mocked(api.POST).mockResolvedValue(ok(rose));
    vi.mocked(apiFetch).mockResolvedValue(answer(200, { ...rose, image: OWN }));
    render(<ProductForm onDone={onDone} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText("Название"), "101 красная роза");
    await user.upload(screen.getByLabelText("Файл с фото товара"), file);
    expect(screen.getByAltText("Фото товара")).toHaveAttribute("src", "blob:roza");
    await user.click(screen.getByRole("button", { name: "Добавить товар" }));

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(uploads()).toEqual(["PUT /api/products/p-1/photo"]);
  });

  it("если фото не загрузилось, повтор не создаёт второй товар", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    const onAdded = vi.fn();
    vi.mocked(api.POST).mockResolvedValue(ok(rose));
    vi.mocked(api.PATCH).mockResolvedValue(ok(rose));
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(answer(415, { detail: "image_invalid_type" }))
      .mockResolvedValueOnce(answer(200, rose));
    render(<ProductForm onDone={onDone} onAdded={onAdded} onClose={vi.fn()} />);

    await user.type(screen.getByLabelText("Название"), "101 красная роза");
    await user.upload(screen.getByLabelText("Файл с фото товара"), file);
    await user.click(screen.getByRole("button", { name: "Добавить товар" }));
    expect(await screen.findByText(/JPEG, PNG или WEBP/)).toBeVisible();
    expect(onDone).not.toHaveBeenCalled();
    expect(onAdded).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Добавить товар" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(api.POST).toHaveBeenCalledTimes(1);
    expect(api.PATCH).toHaveBeenCalledTimes(1);
  });

  it("своё фото можно убрать, не меняя остального", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    vi.mocked(api.DELETE).mockResolvedValue(ok(rose));
    render(<ProductForm product={{ ...rose, image: OWN }} onDone={onDone} onClose={vi.fn()} />);
    expect(screen.getByAltText("Фото товара")).toHaveAttribute("src", `/api${OWN}`);

    await user.click(screen.getByRole("button", { name: "Убрать" }));
    expect(screen.queryByAltText("Фото товара")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Сохранить" }));
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(api.DELETE).toHaveBeenCalledTimes(1);
    expect(api.PATCH).not.toHaveBeenCalled();
  });

  it("в списке фото добавляется одним нажатием, менеджеру кнопки нет", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    vi.mocked(apiFetch).mockResolvedValue(answer(200, { ...rose, image: OWN }));
    const row = (editable: boolean) => (
      <ProductRow product={rose} editable={editable} onEdit={vi.fn()} onChanged={onChanged} />
    );
    const { rerender } = render(row(true));
    expect(screen.getByRole("button", { name: "Добавить фото: 101 красная роза" })).toBeVisible();
    await user.upload(screen.getByLabelText("Файл с фото: 101 красная роза"), file);
    await waitFor(() => expect(onChanged).toHaveBeenCalled());

    rerender(row(false));
    expect(screen.queryByRole("button")).toBeNull();
  });
});
