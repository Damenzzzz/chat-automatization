import { render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { Now } from "./now";

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn() } }));

const session = { shop: { bot_paused: false } };
vi.mock("@/components/shell/session", () => ({ useSession: () => session }));

function conversation(id: string, patch: Record<string, unknown> = {}) {
  return {
    id,
    channel: "whatsapp",
    customer_name: "Айгерим",
    customer_phone: null,
    mode: "bot",
    last_message_at: new Date().toISOString(),
    preview: "Есть пионы?",
    waiting: false,
    lead_status: null,
    ...patch,
  };
}

function answer(items: unknown[]) {
  return Promise.resolve({
    data: { items, counts: {}, next_before: null },
    response: new Response(null, { status: 200 }),
  }) as never;
}

function renderNow() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <Now />
    </SWRConfig>,
  );
}

describe("Now", () => {
  const getMock = vi.mocked(api.GET);

  beforeEach(() => {
    getMock.mockReset();
    session.shop.bot_paused = false;
  });

  it("говорит, сколько покупателей ждут, и считает остальных по состояниям", async () => {
    getMock.mockReturnValue(
      answer([
        conversation("a", { mode: "human", waiting: true, channel: "telegram" }),
        conversation("b", { mode: "human", waiting: true }),
        conversation("c"),
        conversation("d", { lead_status: "done" }),
      ]),
    );

    renderNow();

    expect(
      await screen.findByRole("heading", { name: "2 покупателя ждут вас" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Ждут вас").nextElementSibling).toHaveTextContent("2");
    expect(screen.getByText("Ведёт бот").nextElementSibling).toHaveTextContent("1");
    expect(screen.getByText("Заказ выполнен").nextElementSibling).toHaveTextContent("1");
    expect(screen.getByRole("list", { name: /Лавка магазина/ })).toHaveTextContent("WhatsApp 3");
  });

  it("без ожидающих сообщает, что бот справляется сам", async () => {
    getMock.mockReturnValue(answer([conversation("c")]));

    renderNow();

    expect(await screen.findByRole("heading", { name: "Бот справляется сам" })).toBeInTheDocument();
  });

  it("без диалогов за сутки объясняет, что появится на экране", async () => {
    getMock.mockReturnValue(answer([]));

    renderNow();

    expect(await screen.findByRole("heading", { name: "Пока тихо" })).toBeInTheDocument();
    expect(screen.getByText(/Когда покупатель напишет/)).toBeInTheDocument();
  });

  it("если покупатели не ждут, говорит о решениях владельца", async () => {
    getMock.mockImplementation(((path: string) =>
      path === "/chains/steps"
        ? Promise.resolve({
            data: { items: [], total: 2 },
            response: new Response(null, { status: 200 }),
          })
        : answer([])) as never);

    renderNow();

    expect(await screen.findByRole("heading", { name: "2 решения за вами" })).toBeInTheDocument();
    expect(screen.getByText(/осталось подтвердить/)).toBeInTheDocument();
  });

  it("на паузе напоминает, что сообщения ждут менеджера", async () => {
    session.shop.bot_paused = true;
    getMock.mockReturnValue(answer([conversation("c")]));

    renderNow();

    expect(await screen.findByText(/Бот на паузе/)).toBeInTheDocument();
  });

  it("при сбое показывает ошибку с повтором", async () => {
    getMock.mockReturnValue(
      Promise.resolve({
        error: { detail: "internal" },
        response: new Response(null, { status: 500 }),
      }) as never,
    );

    renderNow();

    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил");
    expect(screen.getByRole("button", { name: "Попробовать снова" })).toBeInTheDocument();
  });
});
