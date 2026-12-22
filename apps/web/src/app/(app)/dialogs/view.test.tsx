import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { DialogsView } from "./view";

const { push, params } = vi.hoisted(() => ({ push: vi.fn(), params: new URLSearchParams() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => params,
}));

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("@/components/dialogs/thread", () => ({
  Thread: ({ id }: { id: string }) => <p>Открытый диалог {id}</p>,
}));

function renderDialogs() {
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <DialogsView />
    </SWRConfig>,
  );
}

describe("DialogsView", () => {
  let listed: unknown[];
  let waiting: number;
  let failed: boolean;
  const cursor = "2026-12-15T12:00:00Z";

  beforeEach(() => {
    waiting = 0;
    listed = [];
    failed = false;
    push.mockClear();
    params.delete("id");
    vi.mocked(api.GET).mockClear();
    vi.mocked(api.GET).mockImplementation(
      async (path, options?: { params?: { query?: { limit?: number; before?: string } } }) => {
        let data: unknown = {
          counts: { waiting },
          items: listed,
          next_before: null,
        };
        const query = options?.params?.query;
        if (path === "/conversations/tags") data = [];
        if (path === "/conversations" && query?.limit === 100) {
          if (failed) {
            return { response: new Response(null, { status: 500 }) } as never;
          }
          data =
            query.before === cursor
              ? {
                  items: [
                    { id: "oldest", waiting: true, last_message_at: "2026-12-14T12:00:00Z" },
                    { id: "answered", waiting: false, last_message_at: "2026-12-13T12:00:00Z" },
                  ],
                  next_before: null,
                }
              : {
                  items: [{ id: "recent", waiting: true, last_message_at: cursor }],
                  next_before: cursor,
                };
        }
        return { data, response: new Response(null, { status: 200 }) } as never;
      },
    );
  });

  it("оставляет нейтральную подсказку, если никто не ждёт ответа", async () => {
    renderDialogs();

    await screen.findByText("Диалогов пока нет");
    expect(screen.getByText("Выберите диалог слева.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Открыть самый давний" })).toBeNull();
  });

  it("открывает самый давний ждущий диалог со второй страницы только по нажатию", async () => {
    waiting = 2;
    renderDialogs();

    expect(await screen.findByText("Ждут ответа: 2")).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
    expect(api.GET).not.toHaveBeenCalledWith(
      "/conversations",
      expect.objectContaining({ params: { query: expect.objectContaining({ limit: 100 }) } }),
    );

    await userEvent.setup().click(screen.getByRole("button", { name: "Открыть самый давний" }));

    expect(api.GET).toHaveBeenCalledWith(
      "/conversations",
      expect.objectContaining({
        params: { query: { filter: "human", limit: 100, before: cursor } },
      }),
    );
    await waitFor(() => expect(push).toHaveBeenCalledWith("/dialogs?id=oldest&filter=human"));
  });

  it("позволяет повторить поиск после ошибки", async () => {
    failed = true;
    waiting = 2;
    renderDialogs();
    const user = userEvent.setup();
    const button = await screen.findByRole("button", { name: "Открыть самый давний" });

    await user.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");
    expect(push).not.toHaveBeenCalled();

    failed = false;
    await user.click(button);
    await waitFor(() => expect(push).toHaveBeenCalledWith("/dialogs?id=oldest&filter=human"));
  });

  it("показывает выбранный диалог вместо подсказки", () => {
    params.set("id", "recent");
    renderDialogs();

    expect(screen.getByText("Открытый диалог recent")).toBeInTheDocument();
    expect(screen.queryByText("Выберите диалог слева.")).toBeNull();
  });

  it("ставит ждущих первыми и листает их клавишами J и K", async () => {
    const row = { tags: [], channel: "telegram", preview: "Здравствуйте", mode: "bot" };
    listed = [
      { ...row, id: "calm", customer_name: "Айгерим", waiting: false, last_message_at: cursor },
      { ...row, id: "urgent", customer_name: "Нурлан", waiting: true, last_message_at: cursor },
    ];
    renderDialogs();
    const groups = await screen.findAllByRole("region");
    expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual([
      "Ждут ответа",
      "Остальные",
    ]);
    expect(groups[0]).toHaveTextContent("Нурлан");

    const user = userEvent.setup();
    await user.keyboard("j");
    expect(push).toHaveBeenLastCalledWith("/dialogs?id=urgent");

    await user.click(screen.getByRole("searchbox", { name: "Поиск по диалогам" }));
    push.mockClear();
    await user.keyboard("j");
    expect(push).not.toHaveBeenCalled();
  });
});
