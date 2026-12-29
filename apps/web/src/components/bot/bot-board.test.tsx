import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { BotBoard } from "./bot-board";

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn() } }));

const session = { me: { id: "1" }, isOwner: true, isAdmin: false };
vi.mock("@/components/shell/session", () => ({ useSession: () => session }));

function answer(patch: object) {
  vi.mocked(api.GET).mockResolvedValue({
    data: {
      status: "answering",
      balance_kzt: 10_000,
      days_left: 12,
      products: { total: 30, without_price: 0 },
      knowledge: { total: 4, unanswered: 0 },
      profile: { version: 2, saved_at: "2026-12-20T10:00:00Z" },
      check: null,
      channels: { working: 1, paused: 0, broken: 0, pending: 0 },
      chains: { enabled: 3, total: 8 },
      ...patch,
    },
    response: new Response(null, { status: 200 }),
  } as never);
}

function show(onOpen = vi.fn()) {
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <BotBoard onOpen={onOpen} />
    </SWRConfig>,
  );
  return onOpen;
}

describe("BotBoard", () => {
  beforeEach(() => {
    session.isOwner = true;
  });

  it("называет состояние бота и открывает проверку одной кнопкой", async () => {
    answer({});
    const onOpen = show();
    expect(await screen.findByRole("heading", { name: "Бот отвечает" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Проверить бота" }));
    expect(onOpen).toHaveBeenCalledWith("check");
    await userEvent.click(screen.getByRole("button", { name: "Собрать с сайта" }));
    expect(onOpen).toHaveBeenCalledWith("site");
  });

  it("говорит состояние каждой части и словами", async () => {
    answer({});
    show();
    expect(await screen.findByRole("link", { name: /^Знает, готово/ })).toHaveAttribute(
      "href",
      "/products",
    );
    expect(screen.getByRole("button", { name: /^Проверен, не готово/ })).toBeInTheDocument();
  });

  it("менеджеру не предлагает разделы владельца", async () => {
    session.isOwner = false;
    answer({ status: "no_balance", balance_kzt: 0, check: undefined });
    show();
    expect(await screen.findByRole("heading", { name: "Бот молчит" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Пополнить баланс" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /^Отвечает/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Собрать с сайта" })).not.toBeInTheDocument();
  });
});
