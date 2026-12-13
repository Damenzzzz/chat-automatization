import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { Queue } from "./queue";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
  },
}));

vi.mock("@/components/shell/session", () => ({
  useSession: () => ({
    shop: { bot_paused: false },
    isOwner: true,
  }),
}));

function renderQueue() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <Queue range={{ date_from: "2026-05-01", date_to: "2026-05-07" }} />
    </SWRConfig>,
  );
}

describe("Queue", () => {
  const getMock = vi.mocked(api.GET);

  beforeEach(() => {
    getMock.mockReset();
  });

  it("показывает ошибку и кнопку повтора при сбое запроса вместо пустого состояния", async () => {
    const user = userEvent.setup();
    getMock.mockImplementation((path) => {
      if (path === "/conversations") {
        return Promise.resolve({
          error: { detail: "internal" },
          response: new Response(null, { status: 500 }),
        }) as never;
      }
      return Promise.resolve({
        data: { items: [], groups: [], total: 0, balance_kzt: 10000, days_left: 30 },
        response: new Response(null, { status: 200 }),
      }) as never;
    });

    renderQueue();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Сервер не ответил. Попробуйте ещё раз через минуту.",
    );
    expect(screen.queryByText(/Всё разобрано/)).not.toBeInTheDocument();

    getMock.mockResolvedValue({
      data: { items: [], groups: [], total: 0, balance_kzt: 10000, days_left: 30 },
      response: new Response(null, { status: 200 }),
    } as never);

    await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
    expect(await screen.findByText(/Всё разобрано/)).toBeInTheDocument();
  });

  it("показывает ожидающих покупателей с кнопкой не меньше 44px на мобильном", async () => {
    getMock.mockImplementation((path) => {
      if (path === "/conversations") {
        return Promise.resolve({
          data: {
            items: [
              {
                id: "conv-1",
                waiting: true,
                channel: "whatsapp",
                customer_name: "Айгерим Құрманғалиева",
                preview: "Қандай гүлдер бар?",
                last_message_at: new Date().toISOString(),
              },
            ],
          },
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      return Promise.resolve({
        data: { items: [], groups: [], total: 0, balance_kzt: 10000, days_left: 30 },
        response: new Response(null, { status: 200 }),
      }) as never;
    });

    renderQueue();

    const action = await screen.findByRole("link", { name: "Ответить" });
    expect(action).toHaveClass("min-h-11");
    expect(screen.getByText(/Айгерим Құрманғалиева/)).not.toHaveClass("truncate");
  });
});
