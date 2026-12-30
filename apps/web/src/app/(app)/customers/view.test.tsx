import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";
import { nav } from "@/test/navigation";

import { CustomersView } from "./view";

const { session } = vi.hoisted(() => ({ session: { isOwner: true } }));
const pushMock = nav.push;
const replaceMock = nav.replace;
const CUSTOMER = "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    PATCH: vi.fn(),
  },
}));

vi.mock("next/navigation", async () =>
  (await import("@/test/navigation")).navigationModule("/customers"),
);

vi.mock("@/components/shell/session", () => ({
  useSession: () => session,
}));

function renderCustomers() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <CustomersView />
    </SWRConfig>,
  );
}

describe("CustomersView", () => {
  const getMock = vi.mocked(api.GET);
  const patchMock = vi.mocked(api.PATCH);

  beforeEach(() => {
    nav.reset();
    session.isOwner = true;
    getMock.mockReset();
    patchMock.mockReset();
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
  });

  it("показывает ошибку запроса с кнопкой повтора и сбрасывает фильтры при пустом списке", async () => {
    const user = userEvent.setup();
    nav.set("tag=%D0%9E%D0%BF%D1%82");
    getMock.mockImplementation((path) => {
      if (path === "/conversations/tags") {
        return Promise.resolve({
          data: [{ tag: "Опт", count: 1 }],
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      return Promise.resolve({
        error: { detail: "internal" },
        response: new Response(null, { status: 500 }),
      }) as never;
    });

    renderCustomers();
    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");

    getMock.mockResolvedValue({
      data: { total: 0, items: [] },
      response: new Response(null, { status: 200 }),
    } as never);

    await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
    expect(await screen.findByText("Таких покупателей нет")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Сбросить фильтры" }));
    expect(pushMock).toHaveBeenCalledWith("/customers");
  });

  it("показывает список покупателей, фильтрует по метке и подгружает ещё", async () => {
    const user = userEvent.setup();
    getMock.mockImplementation((path, options?: { params?: { query?: { offset?: number } } }) => {
      if (path === "/conversations/tags") {
        return Promise.resolve({
          data: [{ tag: "Опт", count: 2 }],
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      const offset = options?.params?.query?.offset ?? 0;
      return Promise.resolve({
        data:
          offset === 0
            ? {
                total: 2,
                items: [
                  {
                    id: "c-1",
                    name: "Айгерим",
                    phone: "+77015550101",
                    channel: "whatsapp",
                    lang: "ru",
                    tags: ["Опт"],
                    note: null,
                    dialogs: 2,
                    last_message_at: "2026-12-20T10:00:00Z",
                    last_conversation_id: "conv-1",
                    leads_count: 2,
                    leads_total_kzt: 32000,
                  },
                ],
              }
            : {
                total: 2,
                items: [
                  {
                    id: "c-2",
                    name: null,
                    phone: null,
                    channel: "web",
                    lang: "kk",
                    tags: [],
                    note: null,
                    dialogs: 1,
                    last_message_at: "2026-12-19T10:00:00Z",
                    last_conversation_id: "conv-2",
                    leads_count: 0,
                    leads_total_kzt: 0,
                  },
                ],
              },
        response: new Response(null, { status: 200 }),
      }) as never;
    });

    renderCustomers();
    const table = await screen.findByRole("table", { name: "Покупатели" });
    expect(within(table).getByText("Айгерим")).toBeInTheDocument();
    expect(within(table).getByText("32 000 ₸")).toBeInTheDocument();
    expect(within(table).getByText("2 заявки")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Скачать CSV" })).toHaveAttribute(
      "href",
      "/api/customers/export",
    );

    await user.click(screen.getByRole("button", { name: "Показать ещё" }));
    expect(await within(table).findByText("Без имени")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /Опт\s*2/ }));
    expect(pushMock).toHaveBeenCalledWith("/customers?tag=%D0%9E%D0%BF%D1%82");
  });

  it("скрывает экспорт от менеджера, открывает карточку и сохраняет метки", async () => {
    const user = userEvent.setup();
    session.isOwner = false;
    const detail = {
      id: CUSTOMER,
      name: "Айгерим",
      phone: "+77015550101",
      channel: "whatsapp",
      lang: "ru",
      tags: ["Опт"],
      note: "Звонить утром",
      dialogs: 1,
      last_message_at: "2026-12-20T10:00:00Z",
      last_conversation_id: "conv-1",
      leads_count: 1,
      leads_total_kzt: 15000,
      first_seen_at: "2026-12-01T10:00:00Z",
      marketing_opt_out: false,
      marketing_opt_out_at: null,
      last_visit: null,
      next_visit: {
        id: "visit-1",
        starts_at: "2026-12-28T10:00:00Z",
        service_name: "Маникюр",
        staff_name: "Дана",
        status: "booked",
      },
      conversations: [
        {
          id: "conv-1",
          channel: "whatsapp",
          mode: "human",
          status: "open",
          last_message_at: "2026-12-20T10:00:00Z",
        },
      ],
      leads: [
        {
          id: "lead-1",
          status: "done",
          total_kzt: 15000,
          created_at: "2026-12-18T10:00:00Z",
        },
      ],
    };

    getMock.mockImplementation((path) => {
      if (path === "/conversations/tags") {
        return Promise.resolve({
          data: [],
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      if (path === "/customers/{customer_id}") {
        return Promise.resolve({
          data: detail,
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      if (path === "/customers/{customer_id}/timeline") {
        return Promise.resolve({
          data: {
            items: [
              {
                id: "lead-1",
                kind: "lead",
                at: "2026-12-18T10:00:00Z",
                title: "Заявка №lead0001",
                detail: "Пионы и ещё 1",
                status: "done",
                amount_kzt: 15000,
                href: "/leads?id=lead-1",
              },
            ],
            next_before: null,
          },
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      if (path === "/booking/settings") {
        return Promise.resolve({
          data: { enabled: true },
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      return Promise.resolve({
        data: { total: 1, items: [detail] },
        response: new Response(null, { status: 200 }),
      }) as never;
    });

    patchMock.mockResolvedValue({
      data: { ...detail, tags: ["Опт", "Постоянный"] },
      response: new Response(null, { status: 200 }),
    } as never);

    renderCustomers();
    expect(screen.queryByRole("link", { name: "Скачать CSV" })).toBeNull();

    const table = await screen.findByRole("table", { name: "Покупатели" });
    const openButton = within(table).getByRole("button", { name: "Айгерим" });
    await user.click(openButton);

    expect(pushMock).toHaveBeenCalledWith(`/customers?id=${CUSTOMER}`, { scroll: false });
    const dialog = await screen.findByRole("dialog", { name: "Карточка покупателя" });
    expect(await within(dialog).findByRole("link", { name: "Открыть диалог" })).toHaveAttribute(
      "href",
      "/dialogs?id=conv-1",
    );
    expect(await within(dialog).findByRole("link", { name: "Записать" })).toHaveAttribute(
      "href",
      `/schedule?customer=${CUSTOMER}`,
    );
    expect(within(dialog).getByRole("link", { name: /Ближайший визит/ })).toHaveAttribute(
      "href",
      "/schedule?id=visit-1",
    );
    const history = await within(dialog).findByRole("link", { name: /Заявка №lead0001/ });
    expect(history).toHaveAttribute("href", "/leads?id=lead-1");
    expect(history).toHaveTextContent("выполнена");
    expect(within(dialog).getAllByText("15 000 ₸").length).toBeGreaterThan(0);

    const tagInput = within(dialog).getByLabelText("Метки покупателя");
    await user.type(tagInput, "Постоянный{Enter}");

    expect(patchMock).toHaveBeenCalledWith("/customers/{customer_id}", {
      params: { path: { customer_id: CUSTOMER } },
      body: { tags: ["Опт", "Постоянный"] },
    });
    expect(await within(dialog).findByText("Постоянный")).toBeInTheDocument();

    patchMock.mockResolvedValueOnce({
      data: { ...detail, name: "Айгерим К.", phone: "+77015559988", tags: ["Опт", "Постоянный"] },
      response: new Response(null, { status: 200 }),
    } as never);
    const nameInput = within(dialog).getByLabelText("Имя");
    await user.clear(nameInput);
    await user.type(nameInput, "Айгерим К.");
    const phoneInput = within(dialog).getByLabelText("Телефон");
    await user.clear(phoneInput);
    await user.type(phoneInput, "+77015559988");
    await user.click(within(dialog).getByRole("button", { name: "Сохранить контакты" }));
    expect(patchMock).toHaveBeenCalledWith("/customers/{customer_id}", {
      params: { path: { customer_id: CUSTOMER } },
      body: { name: "Айгерим К.", phone: "+77015559988" },
    });

    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await user.type(nameInput, " (опт)");
    await user.click(within(dialog).getByRole("button", { name: "Закрыть карточку" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(nameInput).toHaveValue("Айгерим К. (опт)");

    confirm.mockReturnValue(true);
    await user.click(within(dialog).getByRole("button", { name: "Закрыть карточку" }));
    expect(replaceMock).toHaveBeenCalledWith("/customers", { scroll: false });
    expect(openButton).toHaveFocus();
    expect(screen.queryByRole("dialog")).toBeNull();
    confirm.mockRestore();
  });

  it("открывает карточку по ссылке и говорит, если покупателя нет", async () => {
    nav.set(`id=${CUSTOMER}`);
    getMock.mockImplementation((path) => {
      if (path === "/customers/{customer_id}") {
        return Promise.resolve({
          error: { detail: "customer_not_found" },
          response: new Response(null, { status: 404 }),
        }) as never;
      }
      return Promise.resolve({
        data: path === "/customers" ? { total: 0, items: [] } : [],
        response: new Response(null, { status: 200 }),
      }) as never;
    });

    renderCustomers();
    const dialog = await screen.findByRole("dialog", { name: "Карточка покупателя" });
    expect(await within(dialog).findByText("Такого покупателя нет")).toBeInTheDocument();
    await userEvent.setup().click(within(dialog).getByRole("button", { name: "Закрыть" }));
    expect(replaceMock).toHaveBeenCalledWith("/customers", { scroll: false });
  });

  it("закрывает окно карточки, когда страницу прячут", async () => {
    nav.set("id=not-an-id");
    getMock.mockResolvedValue({
      data: { total: 0, items: [] },
      response: new Response(null, { status: 200 }),
    } as never);

    const view = renderCustomers();
    const dialog = await screen.findByRole("dialog", { name: "Карточка покупателя" });
    expect(within(dialog).getByText("Такого покупателя нет")).toBeInTheDocument();
    const node = dialog as HTMLDialogElement;
    view.unmount();
    expect(node.open).toBe(false);
    expect(replaceMock).not.toHaveBeenCalled();
  });

  it("показывает в поле тот поиск, по которому отобран список", () => {
    nav.set("q=Алия");
    getMock.mockResolvedValue({
      data: { total: 0, items: [] },
      response: new Response(null, { status: 200 }),
    } as never);
    renderCustomers();
    const field = screen.getByPlaceholderText("Имя или телефон");
    expect(field).toHaveValue("Алия");
    act(() => nav.set(""));
    expect(field).toHaveValue("");
  });
});
