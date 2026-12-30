import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { Queue } from "./queue";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    PATCH: vi.fn(),
    POST: vi.fn(),
  },
}));

const session = vi.hoisted(() => ({ me: undefined as { demo: boolean } | undefined }));

vi.mock("@/components/shell/session", () => ({
  useSession: () => ({
    me: session.me,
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
    session.me = undefined;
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

  it("ставит срочное сверху и даёт взять заявку в работу прямо в строке", async () => {
    const user = userEvent.setup();
    session.me = { demo: false };
    const soon = new Date(Date.now() + 5 * 3_600_000).toISOString();
    const lead = {
      id: "lead-1",
      number: 12,
      status: "new",
      contact_name: "Дана",
      contact_phone: "+77010000000",
      total_kzt: 18_000,
      remind_at: null,
      note: null,
      conversation_id: null,
      updated_at: "2026-12-20T10:00:00Z",
    };
    getMock.mockImplementation((path, options) => {
      const query = (options as { params?: { query?: Record<string, unknown> } } | undefined)
        ?.params?.query;
      const ok = (data: unknown) =>
        Promise.resolve({ data, response: new Response(null, { status: 200 }) }) as never;
      if (path === "/bot-state") return ok({ status: "no_balance", balance_kzt: 0, days_left: 0 });
      if (path === "/leads" && query?.status === "new") return ok({ items: [lead] });
      if (path === "/tenders") {
        return ok({
          items: [
            { id: "t1", title: "Бумага А4", stage: "preparing", deadline_at: soon, amount_kzt: 9 },
          ],
        });
      }
      if (path === "/conversations") {
        return ok({
          items: [
            {
              id: "conv-1",
              waiting: true,
              channel: "telegram",
              customer_name: "Ерлан",
              preview: "Есть доставка?",
              last_message_at: new Date().toISOString(),
            },
          ],
        });
      }
      return ok({ items: [], groups: [], total: 0 });
    });
    vi.mocked(api.PATCH).mockResolvedValue({
      data: { ...lead, status: "in_progress", assignee_id: null, assignee_name: null },
      response: new Response(null, { status: 200 }),
    } as never);

    renderQueue();

    await screen.findByText("Закупка: Бумага А4");
    const titles = screen.getAllByRole("listitem").map((row) => row.textContent ?? "");
    expect(titles[0]).toMatch(/Баланс закончился/);
    expect(titles[1]).toMatch(/Ерлан/);
    expect(titles.findIndex((text) => text.includes("Дана"))).toBeLessThan(
      titles.findIndex((text) => text.includes("Закупка")),
    );

    const leadRow = screen.getByText(/Новая заявка № 12/).closest("li")!;
    await user.click(within(leadRow).getByRole("button", { name: "Взять в работу: заявка 12" }));
    expect(api.PATCH).toHaveBeenCalledWith("/leads/{lead_id}", {
      params: { path: { lead_id: "lead-1" } },
      body: { status: "in_progress" },
    });
    expect(screen.getByRole("link", { name: "Открыть лот" })).toHaveAttribute(
      "href",
      "/tenders?id=t1",
    );
  });

  it("ставит шаги цепочек между диалогами и новыми заявками и отправляет сообщение в строке", async () => {
    session.me = { demo: false };
    const user = userEvent.setup();
    const ok = (data: unknown) =>
      Promise.resolve({ data, response: new Response(null, { status: 200 }) }) as never;
    const step = (id: string, minutes: number, message: string | null) => ({
      id,
      chain: "back_in_stock",
      title: message ? "Сообщить о поступлении" : "Подготовить поставку",
      summary: "Розы «Эквадор»",
      status: "needs_owner",
      reason: null,
      due_at: new Date(Date.now() - minutes * 60_000).toISOString(),
      done_at: null,
      customer: message ? { id: "c1", name: "Айгерим" } : null,
      link: { type: "product", id: "p1", href: "/products?id=p1" },
      message,
    });
    getMock.mockImplementation((path, options) => {
      const query = (options as { params?: { query?: Record<string, unknown> } } | undefined)
        ?.params?.query;
      if (path === "/chains/steps") {
        return ok({
          items: [step("s1", 5, "Розы снова в наличии"), step("s2", 90, null)],
          total: 2,
        });
      }
      if (path === "/leads" && query?.status === "new") {
        return ok({
          items: [
            {
              id: "lead-1",
              number: 12,
              status: "new",
              contact_name: "Дана",
              contact_phone: null,
              total_kzt: null,
              remind_at: null,
              note: null,
              conversation_id: null,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            },
          ],
        });
      }
      if (path === "/conversations") {
        return ok({
          items: [
            {
              id: "conv-1",
              waiting: true,
              channel: "telegram",
              customer_name: "Ерлан",
              preview: "Есть доставка?",
              last_message_at: new Date().toISOString(),
            },
          ],
        });
      }
      return ok({ items: [], groups: [], total: 0, balance_kzt: 10000, days_left: 30 });
    });
    vi.mocked(api.POST).mockResolvedValue({
      data: step("s1", 5, "Розы снова в наличии"),
      response: new Response(null, { status: 200 }),
    } as never);

    renderQueue();

    await screen.findByText("Сообщить о поступлении: Айгерим");
    const titles = screen.getAllByRole("listitem").map((row) => row.textContent ?? "");
    const at = (text: string) => titles.findIndex((row) => row.includes(text));
    expect(at("Ерлан")).toBeLessThan(at("Подготовить поставку"));
    expect(at("Подготовить поставку")).toBeLessThan(at("Сообщить о поступлении"));
    expect(at("Сообщить о поступлении")).toBeLessThan(at("Дана"));

    const row = screen.getByText("Сообщить о поступлении: Айгерим").closest("li")!;
    expect(within(row).getByRole("link", { name: "Открыть" })).toHaveAttribute(
      "href",
      "/products?id=p1",
    );
    await user.click(within(row).getByRole("button", { name: "Отправить" }));
    expect(api.POST).toHaveBeenCalledWith("/chains/steps/{step_id}/approve", {
      params: { path: { step_id: "s1" } },
      body: undefined,
    });
    const task = screen.getByText("Подготовить поставку").closest("li")!;
    expect(within(task).getByRole("button", { name: "Готово" })).toBeInTheDocument();
  });

  it("не пишет «Бот отвечает сам», пока нет ни одного канала", async () => {
    session.me = { demo: false };
    getMock.mockImplementation((path) => {
      const data =
        path === "/bot-state"
          ? { status: "no_channel", balance_kzt: 5000, days_left: null }
          : { items: [], groups: [], total: 0 };
      return Promise.resolve({ data, response: new Response(null, { status: 200 }) }) as never;
    });
    renderQueue();
    expect(await screen.findByText("Бот ещё нигде не отвечает")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Подключить канал" })).toHaveAttribute(
      "href",
      "/channels",
    );
    expect(screen.queryByText(/Бот отвечает сам/)).toBeNull();
  });

  it("напоминание о заявке без диалога ведёт к самой заявке", async () => {
    session.me = { demo: false };
    const lead = { id: "lead-7", number: 7, status: "in_progress", contact_name: "Дана" };
    getMock.mockImplementation((path, options) => {
      const query = (options as { params?: { query?: { due?: boolean } } } | undefined)?.params
        ?.query;
      const items = path === "/leads" && query?.due ? [{ ...lead, conversation_id: null }] : [];
      return Promise.resolve({
        data: { items, groups: [], total: 0 },
        response: new Response(null, { status: 200 }),
      }) as never;
    });
    renderQueue();
    const row = (await screen.findByText("Пора напомнить: Дана")).closest("li")!;
    expect(within(row).getByRole("link")).toHaveAttribute("href", "/leads?id=lead-7");
  });

  it("показывает ошибки проверки бота, пока характер не поменяли", async () => {
    session.me = { id: "1" } as never;
    const answer = (outdated: boolean) =>
      getMock.mockImplementation(
        (path) =>
          Promise.resolve({
            data:
              path === "/bot-state"
                ? {
                    status: "answering",
                    balance_kzt: 5000,
                    days_left: 60,
                    check: { correct: 10, total: 12, outdated },
                  }
                : { items: [], groups: [], total: 0 },
            response: new Response(null, { status: 200 }),
          }) as never,
      );

    answer(false);
    const view = renderQueue();
    expect(await screen.findByText("Бот ошибся на проверке")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Разобрать" })).toHaveAttribute("href", "/bot");
    view.unmount();

    answer(true);
    renderQueue();
    expect(await screen.findByText(/Всё разобрано/)).toBeInTheDocument();
  });
});
