import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { FollowupQueue } from "./followup-queue";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    POST: vi.fn(),
  },
}));

function renderQueue() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <FollowupQueue />
    </SWRConfig>,
  );
}

describe("FollowupQueue", () => {
  const getMock = vi.mocked(api.GET);

  beforeEach(() => {
    getMock.mockReset();
  });

  it("объявляет загрузку через status, показывает ошибку с повтором и пустое состояние", async () => {
    const user = userEvent.setup();
    let resolveFirst!: (value: unknown) => void;
    getMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }) as never,
    );

    renderQueue();
    expect(screen.getByRole("status")).toHaveTextContent("Загружаем очередь…");

    resolveFirst({
      error: { detail: "internal" },
      response: new Response(null, { status: 500 }),
    });

    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");

    getMock.mockResolvedValueOnce({
      data: [],
      response: new Response(null, { status: 200 }),
    } as never);

    await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
    expect(await screen.findByText(/Очередь пуста/)).toBeInTheDocument();
  });

  it("делает ссылку на диалог не меньше 44px и подсказывает про минимум символов", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValue({
      data: [
        {
          id: "f-1",
          conversation_id: "c-1",
          customer_name: "Дина",
          channel: "telegram",
          text: "Здравствуйте! Вы интересовались пионами.",
          created_at: "2026-05-01T10:00:00Z",
        },
      ],
      response: new Response(null, { status: 200 }),
    } as never);

    renderQueue();

    const link = await screen.findByRole("link", { name: "Открыть диалог" });
    expect(link).toHaveClass("min-h-11");

    const textarea = screen.getByLabelText("Сообщение покупателю");
    await user.clear(textarea);
    await user.type(textarea, "Привет");

    expect(textarea).toHaveAccessibleDescription(/Минимум 10 символов/);
    expect(screen.getByRole("button", { name: "Отправить" })).toBeDisabled();
  });
});
