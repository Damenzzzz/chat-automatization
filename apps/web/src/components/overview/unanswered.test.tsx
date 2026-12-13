import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { Unanswered } from "./unanswered";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    POST: vi.fn(),
  },
}));

function renderUnanswered() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <Unanswered range={{ date_from: "2026-05-01", date_to: "2026-05-07" }} />
    </SWRConfig>,
  );
}

describe("Unanswered", () => {
  const getMock = vi.mocked(api.GET);

  beforeEach(() => {
    getMock.mockReset();
  });

  it("показывает ошибку загрузки с кнопкой повтора и пустое состояние при отсутствии вопросов", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValueOnce({
      error: { detail: "internal" },
      response: new Response(null, { status: 500 }),
    } as never);

    renderUnanswered();

    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");

    getMock.mockResolvedValueOnce({
      data: { total: 0, groups: [] },
      response: new Response(null, { status: 200 }),
    } as never);

    await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
    expect(await screen.findByText("Бот справился со всеми вопросами")).toBeInTheDocument();
  });

  it("возвращает фокус на кнопку «Ответить» после отмены формы ответа", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValue({
      data: {
        total: 2,
        groups: [
          {
            ids: ["u-1"],
            question: "Есть доставка в Каскелен?",
            count: 2,
            last_asked_at: "2026-05-05T10:00:00Z",
            examples: ["Есть доставка в Каскелен?"],
          },
        ],
      },
      response: new Response(null, { status: 200 }),
    } as never);

    renderUnanswered();

    const replyButton = await screen.findByRole("button", { name: "Ответить" });
    await user.click(replyButton);
    expect(screen.getByLabelText("Ответ для бота")).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Отмена" }));
    expect(screen.getByRole("button", { name: "Ответить" })).toHaveFocus();
  });
});
