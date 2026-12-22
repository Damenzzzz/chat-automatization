import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/lib/api/client";

import { ArticleCard, sourceLabel } from "./article-card";

vi.mock("@/lib/api/client", () => ({
  api: {
    PATCH: vi.fn(),
    DELETE: vi.fn(),
  },
}));

const baseArticle: Schemas["KbItem"] = {
  id: "kb-42",
  title: "График работы",
  text: "Ежедневно с 09:00 до 21:00.",
  source: "manual",
  created_at: "2026-05-10T07:00:00Z",
  updated_at: "2026-05-10T08:30:00Z",
  indexing: false,
};

describe("sourceLabel", () => {
  it("переводит источник статьи в понятную подпись", () => {
    expect(sourceLabel("manual")).toBe("Вручную");
    expect(sourceLabel("unanswered")).toBe("Из вопросов покупателей");
    expect(sourceLabel("setup")).toBe("При настройке");
  });
});

describe("ArticleCard", () => {
  const patchMock = vi.mocked(api.PATCH);
  const deleteMock = vi.mocked(api.DELETE);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-05-10T12:00:00Z"));
    patchMock.mockReset();
    deleteMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("показывает состояние индексации, время обновления и скрывает действия при editable=false", () => {
    render(
      <ArticleCard
        article={{ ...baseArticle, title: null, source: "unanswered", indexing: true }}
        editable={false}
        onChanged={vi.fn()}
      />,
    );

    expect(screen.getByText("Без заголовка")).toBeInTheDocument();
    expect(screen.getByText("Из вопросов покупателей")).toBeInTheDocument();
    expect(screen.getByText("Бот ещё запоминает")).toBeInTheDocument();
    expect(screen.getByText("Обновлено 08:30")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("не показывает метку индексации после её завершения", () => {
    render(<ArticleCard article={baseArticle} editable onChanged={vi.fn()} />);

    expect(screen.queryByText("Бот ещё запоминает")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Изменить: График работы" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Удалить: График работы" })).toBeInTheDocument();
  });

  it("переключается в редактирование и уведомляет родителя после сохранения", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    patchMock.mockResolvedValue({
      data: baseArticle,
      response: new Response(null, { status: 200 }),
    } as never);

    render(<ArticleCard article={baseArticle} editable onChanged={onChanged} />);

    await user.click(screen.getByRole("button", { name: "Изменить: График работы" }));
    expect(screen.getByLabelText("Текст статьи")).toHaveValue("Ежедневно с 09:00 до 21:00.");

    await user.click(screen.getByRole("button", { name: "Сохранить" }));

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(screen.queryByLabelText("Текст статьи")).not.toBeInTheDocument();
  });

  it("удаляет статью после подтверждения и показывает ошибку API при сбое удаления", async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();

    deleteMock.mockResolvedValueOnce({
      error: { detail: "kb_not_found" },
      response: new Response(null, { status: 404 }),
    } as never);

    render(<ArticleCard article={baseArticle} editable onChanged={onChanged} />);

    await user.click(screen.getByRole("button", { name: "Удалить: График работы" }));
    await user.click(screen.getByRole("button", { name: "Удалить статью" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Статья не найдена: возможно, её уже удалили. Обновите страницу.",
    );
    expect(onChanged).not.toHaveBeenCalled();

    deleteMock.mockResolvedValueOnce({
      data: undefined,
      response: new Response(null, { status: 204 }),
    } as never);
    await user.click(screen.getByRole("button", { name: "Удалить статью" }));

    expect(deleteMock).toHaveBeenLastCalledWith("/kb/{chunk_id}", {
      params: { path: { chunk_id: "kb-42" } },
    });
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  });
});
