import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { BotView } from "./view";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    POST: vi.fn(),
    PUT: vi.fn(),
  },
}));

vi.mock("@/components/shell/session", () => ({
  useSession: () => ({
    me: { id: "1" },
    shop: { niche: null },
    isOwner: true,
  }),
}));

vi.mock("@/lib/niches", () => ({
  useNiches: () => ({ niches: [], titles: [] }),
}));

describe("BotView", () => {
  const getMock = vi.mocked(api.GET);

  beforeEach(() => {
    getMock.mockReset();
    Element.prototype.scrollTo = vi.fn();
  });

  it("показывает ошибку загрузки списка версий вместо пустого текста и повторяет запрос", async () => {
    const user = userEvent.setup();
    let versionFail = true;
    getMock.mockImplementation((path) => {
      if (path === "/bot-profile/versions" && versionFail) {
        return Promise.resolve({
          error: { detail: "internal" },
          response: new Response(null, { status: 500 }),
        }) as never;
      }
      if (path === "/bot-profile/versions") {
        return Promise.resolve({
          data: [],
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      if (path !== "/bot-profile") {
        return Promise.resolve({
          data: null,
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      return Promise.resolve({
        data: {
          version: 1,
          tone: "Дружелюбный",
          greeting: null,
          rules: {},
          languages: ["ru"],
          model_policy: {},
          created_at: "2026-05-01T00:00:00Z",
        },
        response: new Response(null, { status: 200 }),
      }) as never;
    });

    render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <BotView />
      </SWRConfig>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");
    expect(screen.queryByText("Версии появятся после первого сохранения.")).not.toBeInTheDocument();

    versionFail = false;
    await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
    expect(
      await screen.findByText("Версии появятся после первого сохранения."),
    ).toBeInTheDocument();
  });
});
