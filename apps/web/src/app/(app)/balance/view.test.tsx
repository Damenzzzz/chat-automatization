import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { BalanceView } from "./view";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    POST: vi.fn(),
  },
  apiFetch: vi.fn(),
}));

vi.mock("@/components/shell/session", () => ({
  useSession: () => ({ isOwner: true }),
}));

describe("BalanceView", () => {
  const getMock = vi.mocked(api.GET);
  const postMock = vi.mocked(api.POST);

  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
  });

  it("показывает ошибку загрузки уведомлений с кнопкой повтора и ошибку отметки прочитанным", async () => {
    const user = userEvent.setup();
    let notificationsFail = true;

    getMock.mockImplementation((path) => {
      if (path === "/balance") {
        return Promise.resolve({
          data: {
            balance_kzt: 120000,
            spent_7d_kzt: 5000,
            replies_7d: 25,
            days_left: 20,
            last_topup_kzt: 100000,
          },
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      if (notificationsFail) {
        return Promise.resolve({
          error: { detail: "internal" },
          response: new Response(null, { status: 500 }),
        }) as never;
      }
      return Promise.resolve({
        data: [
          {
            id: "n-1",
            text: "Осталось 20% баланса",
            created_at: "2026-05-01T10:00:00Z",
            read_at: null,
          },
        ],
        response: new Response(null, { status: 200 }),
      }) as never;
    });

    postMock.mockResolvedValueOnce({
      error: { detail: "internal" },
      response: new Response(null, { status: 500 }),
    } as never);

    render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <BalanceView />
      </SWRConfig>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");
    expect(screen.queryByText(/Предупредим, когда останется/)).not.toBeInTheDocument();

    notificationsFail = false;
    await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
    expect(await screen.findByText("Осталось 20% баланса")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Прочитано" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");
  });
});
