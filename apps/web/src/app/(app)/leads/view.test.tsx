import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";
import { nav } from "@/test/navigation";

import { LeadsView } from "./view";

const pushMock = nav.push;
const LEAD = "6f1c2d3e-0000-4000-8000-000000000001";
const EMPTY = {
  items: [],
  next_before: null,
  counts: { new: 0, in_progress: 0, done: 0, cancelled: 0, mine: 0, overdue: 0 },
};

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
  },
}));

vi.mock("next/navigation", async () =>
  (await import("@/test/navigation")).navigationModule("/leads"),
);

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
    nav.reset("status=new");
    getMock.mockReset();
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

  it("открывает заявку по ссылке со ссылками на диалог, покупателя и визит", async () => {
    const user = userEvent.setup();
    nav.reset(`id=${LEAD}`);
    getMock.mockImplementation((path) => {
      if (path === "/leads/{lead_id}") {
        return Promise.resolve({
          data: {
            id: LEAD,
            number: "6f1c2d3e",
            conversation_id: "conv-1",
            customer_id: "cust-1",
            appointment_id: "visit-1",
            items: [{ name: "Пионы", qty: 5 }],
            total_kzt: 25000,
            contact_name: "Айгерим",
            contact_phone: null,
            address: null,
            delivery_at: null,
            delivery_note: null,
            comment: null,
            status: "new",
            assignee_id: null,
            assignee_name: null,
            cancel_reason: null,
            remind_at: null,
            note: null,
            created_at: "2026-12-20T10:00:00Z",
            updated_at: "2026-12-20T10:00:00Z",
            channel: "whatsapp",
            tags: [],
          },
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      return Promise.resolve({
        data: path === "/team" ? [] : EMPTY,
        response: new Response(null, { status: 200 }),
      }) as never;
    });

    renderLeads();
    const panel = await screen.findByRole("region", { name: "Заявка № 6f1c2d3e" });
    expect(within(panel).getByRole("link", { name: "Открыть диалог" })).toHaveAttribute(
      "href",
      "/dialogs?id=conv-1",
    );
    expect(within(panel).getByRole("link", { name: "Карточка покупателя" })).toHaveAttribute(
      "href",
      "/customers?id=cust-1",
    );
    expect(within(panel).getByRole("link", { name: "Визит по заявке" })).toHaveAttribute(
      "href",
      "/schedule?id=visit-1",
    );

    await user.click(within(panel).getByRole("button", { name: "Закрыть заявку" }));
    expect(nav.replace).toHaveBeenCalledWith("/leads", { scroll: false });
    expect(screen.queryByRole("region", { name: /Заявка №/ })).toBeNull();
  });

  it("говорит, что заявки нет, если ссылка устарела", async () => {
    nav.reset(`id=${LEAD}`);
    getMock.mockImplementation((path) => {
      if (path === "/leads/{lead_id}") {
        return Promise.resolve({
          error: { detail: "lead_not_found" },
          response: new Response(null, { status: 404 }),
        }) as never;
      }
      return Promise.resolve({
        data: path === "/team" ? [] : EMPTY,
        response: new Response(null, { status: 200 }),
      }) as never;
    });

    renderLeads();
    expect(await screen.findByText("Такой заявки нет")).toBeInTheDocument();
  });

  it("очищает поле поиска, когда в меню снова нажали «Заявки»", async () => {
    const user = userEvent.setup();
    getMock.mockImplementation(
      (path) =>
        Promise.resolve({
          data: path === "/team" ? [] : EMPTY,
          response: new Response(null, { status: 200 }),
        }) as never,
    );
    renderLeads();
    const field = screen.getByPlaceholderText("Имя, телефон или номер");
    await user.type(field, "Алия");
    await waitFor(() => expect(new URLSearchParams(nav.search).get("q")).toBe("Алия"));
    expect(field).toHaveValue("Алия");
    act(() => nav.set(""));
    expect(field).toHaveValue("");
  });
});
