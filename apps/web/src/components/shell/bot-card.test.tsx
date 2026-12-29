import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { BotCard } from "./bot-card";
import { balanceLine } from "./bot-state";

const session = vi.hoisted(() => ({
  isOwner: true,
  shop: { bot_paused: false },
  refresh: vi.fn(),
}));

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn(), PATCH: vi.fn() } }));
vi.mock("./session", () => ({
  useSession: () => ({ me: { role: "owner" }, isAdmin: false, ...session }),
}));

function show(status: string) {
  vi.mocked(api.GET).mockResolvedValue({
    data: { status, balance_kzt: 0, days_left: null },
    response: new Response(null, { status: 200 }),
  } as never);
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <BotCard />
    </SWRConfig>,
  );
}

describe("BotCard", () => {
  beforeEach(() => {
    session.isOwner = true;
    session.shop = { bot_paused: false };
    vi.mocked(api.PATCH).mockReset();
  });

  it("без денег не говорит «Бот отвечает» и ведёт к пополнению", async () => {
    show("no_balance");
    expect(await screen.findByText("Бот молчит")).toBeInTheDocument();
    expect(screen.queryByText("Бот отвечает")).toBeNull();
    expect(screen.getByRole("link", { name: "Пополнить баланс" })).toHaveAttribute(
      "href",
      "/balance",
    );
  });

  it("без канала зовёт подключить его и не предлагает паузу", async () => {
    show("no_channel");
    expect(await screen.findByRole("link", { name: "Подключить канал" })).toHaveAttribute(
      "href",
      "/channels",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("ставит работающего бота на паузу", async () => {
    vi.mocked(api.PATCH).mockResolvedValue({
      data: {},
      response: new Response(null, { status: 200 }),
    } as never);
    show("answering");
    await screen.findByText("Бот отвечает");
    await userEvent.setup().click(screen.getByRole("button", { name: "Поставить на паузу" }));
    expect(api.PATCH).toHaveBeenCalledWith("/shop", { body: { bot_paused: true } });
    await waitFor(() => expect(session.refresh).toHaveBeenCalled());
  });

  it("менеджеру показывает причину без закрытых для него ссылок", async () => {
    session.isOwner = false;
    show("no_balance");
    expect(await screen.findByText("Покупателям отвечаете вы")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("balanceLine", () => {
  it("называет запас в днях только когда он известен", () => {
    const text = (balance_kzt: number, days_left: number | null) =>
      balanceLine({ balance_kzt, days_left }).replace(/\u00a0/g, " ");
    expect(text(500, null)).toBe("На балансе 500 ₸");
    expect(text(500, 0)).toBe("500 ₸, меньше чем на день");
    expect(text(500, 2)).toBe("500 ₸, хватит на 2 дня");
    expect(text(0, 0)).toBe("На балансе 0 ₸");
  });
});
