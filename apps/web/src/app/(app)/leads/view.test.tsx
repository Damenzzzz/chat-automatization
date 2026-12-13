import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { LeadsView } from "./view";

const pushMock = vi.fn();
const replaceMock = vi.fn();
let currentSearch = "status=new";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: replaceMock }),
  useSearchParams: () => new URLSearchParams(currentSearch),
}));

vi.mock("@/components/shell/session", () => ({
  useSession: () => ({ isOwner: true }),
}));

function renderLeads() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <LeadsView />
    </SWRConfig>,
  );
}

describe("LeadsView", () => {
  const getMock = vi.mocked(api.GET);

  beforeEach(() => {
    currentSearch = "status=new";
    getMock.mockReset();
    pushMock.mockReset();
    replaceMock.mockReset();
  });

  it("показывает ошибку запроса с кнопкой повтора и сбрасывает фильтры при пустом списке", async () => {
    const user = userEvent.setup();
    getMock.mockImplementation((path) => {
      if (path === "/team") {
        return Promise.resolve({
          data: [],
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      return Promise.resolve({
        error: { detail: "internal" },
        response: new Response(null, { status: 500 }),
      }) as never;
    });

    renderLeads();
    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");

    getMock.mockResolvedValue({
      data: {
        items: [],
        next_before: null,
        counts: { new: 0, in_progress: 0, done: 0, cancelled: 0, mine: 0, overdue: 0 },
      },
      response: new Response(null, { status: 200 }),
    } as never);

    await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
    expect(await screen.findByText("Таких заявок нет")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Сбросить фильтры" }));
    expect(pushMock).toHaveBeenCalledWith("/leads");
  });
});
