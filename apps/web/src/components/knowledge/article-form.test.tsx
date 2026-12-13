import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/lib/api/client";

import { ArticleForm } from "./article-form";

vi.mock("@/lib/api/client", () => ({
  api: {
    POST: vi.fn(),
    PATCH: vi.fn(),
  },
}));

const sampleArticle: Schemas["KbItem"] = {
  id: "kb-1",
  title: "Доставка по Алматы",
  text: "Курьер привезёт заказ за 2 часа.",
  source: "manual",
  created_at: "2026-05-01T10:00:00Z",
  updated_at: "2026-05-01T10:00:00Z",
  indexing: false,
};

describe("ArticleForm", () => {
  const postMock = vi.mocked(api.POST);
  const patchMock = vi.mocked(api.PATCH);

  beforeEach(() => {
    postMock.mockReset();
    patchMock.mockReset();
  });

  it("проверяет пустой или пробельный текст статьи и сбрасывает ошибку при вводе", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();

    render(<ArticleForm onDone={onDone} onCancel={vi.fn()} />);

    const textarea = screen.getByLabelText("Текст статьи");
    await user.type(textarea, "   ");
    await user.click(screen.getByRole("button", { name: "Добавить статью" }));

    expect(textarea).toHaveAttribute("aria-invalid", "true");
    expect(textarea).toHaveAccessibleDescription("3 / 4000 Напишите текст статьи.");
    expect(postMock).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();

    await user.type(textarea, "Самовывоз бесплатный");
    expect(textarea).not.toHaveAttribute("aria-invalid");

    await user.clear(textarea);
    fireEvent.submit(textarea.closest("form")!);
    expect(textarea).toHaveAttribute("aria-invalid", "true");
    expect(textarea).toHaveAccessibleDescription("0 / 4000 Напишите текст статьи.");
  });

  it("отправляет новую статью с обрезанными пробелами, блокируя кнопки во время запроса", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    let resolveRequest!: (value: unknown) => void;
    postMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRequest = resolve;
        }) as never,
    );

    render(<ArticleForm initialTitle="   " onDone={onDone} onCancel={vi.fn()} />);

    await user.type(screen.getByLabelText("Текст статьи"), "  Работаем с 9 до 21  ");
    await user.click(screen.getByRole("button", { name: "Добавить статью" }));

    expect(postMock).toHaveBeenCalledWith("/kb", {
      body: { title: null, text: "Работаем с 9 до 21" },
    });
    expect(screen.getByRole("button", { name: "Добавить статью" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(screen.getByRole("button", { name: "Отмена" })).toBeDisabled();

    resolveRequest({
      data: sampleArticle,
      response: new Response(null, { status: 201 }),
    });

    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("редактирует существующую статью через PATCH", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();
    patchMock.mockResolvedValue({
      data: sampleArticle,
      response: new Response(null, { status: 200 }),
    } as never);

    render(<ArticleForm article={sampleArticle} onDone={onDone} onCancel={vi.fn()} />);

    const titleInput = screen.getByLabelText("Заголовок");
    expect(titleInput).toHaveValue("Доставка по Алматы");
    await user.clear(titleInput);
    await user.type(titleInput, "  Доставка и самовывоз  ");

    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    expect(patchMock).toHaveBeenCalledWith("/kb/{chunk_id}", {
      params: { path: { chunk_id: "kb-1" } },
      body: { title: "Доставка и самовывоз", text: "Курьер привезёт заказ за 2 часа." },
    });
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
  });

  it("показывает переведённую ошибку API и ошибку сети без вызова onDone", async () => {
    const user = userEvent.setup();
    const onDone = vi.fn();

    postMock.mockResolvedValueOnce({
      error: { detail: "demo_read_only" },
      response: new Response(null, { status: 403 }),
    } as never);

    render(<ArticleForm onDone={onDone} onCancel={vi.fn()} />);

    await user.type(screen.getByLabelText("Текст статьи"), "Условия возврата");
    await user.click(screen.getByRole("button", { name: "Добавить статью" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "В демо-магазине это отключено. Подключите свой магазин, чтобы настроить всё под себя.",
    );
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Добавить статью" })).toBeEnabled();

    postMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await user.click(screen.getByRole("button", { name: "Добавить статью" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Нет связи с сервером. Проверьте интернет и попробуйте снова.",
    );
  });

  it("вызывает onCancel при нажатии Отмена", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();

    render(<ArticleForm onDone={vi.fn()} onCancel={onCancel} />);

    await user.click(screen.getByRole("button", { name: "Отмена" }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
