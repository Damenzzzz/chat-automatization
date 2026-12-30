import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import type { Chain, Step } from "./catalog";
import { ChainsTab } from "./chains-tab";

const nav = vi.hoisted(() => ({ params: new URLSearchParams(), replace: vi.fn() }));
const session = vi.hoisted(() => ({ isOwner: true, demo: false }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => nav.params,
  useRouter: () => ({ replace: nav.replace }),
  usePathname: () => "/services",
}));
vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));
vi.mock("@/components/shell/session", () => ({
  useSession: () => ({ isOwner: session.isOwner, me: { demo: session.demo } }),
}));

function chain(overrides: Partial<Chain>): Chain {
  return {
    kind: "back_in_stock",
    title: "Товар снова в наличии",
    when: "Товар, которого не было, снова появился на складе",
    then: ["Бот пишет каждому, кто просил", "Сначала текст видите вы"],
    enabled: true,
    settings: { mode: "approve", text: "Здравствуйте! «{товар}» снова в наличии." },
    defaults: { mode: "approve", text: "Здравствуйте! «{товар}» снова в наличии." },
    missing: [],
    stats: { done_30d: 12, waiting: 3 },
    ...overrides,
  };
}

const chains: Chain[] = [
  chain({}),
  chain({
    kind: "after_purchase",
    title: "После покупки",
    when: "Заявка выполнена",
    then: ["Покупателю ставится метка", "Через несколько дней бот просит отзыв"],
    enabled: false,
    settings: { mode: "approve", tag: true, review_days: 3, review_text: "Спасибо за покупку!" },
    defaults: { mode: "approve", tag: true, review_days: 3, review_text: "Спасибо за покупку!" },
    missing: [
      {
        code: "no_channel",
        text: "Подключите WhatsApp, Telegram или Instagram",
        href: "/channels",
      },
    ],
    stats: { done_30d: 0, waiting: 0 },
  }),
  chain({
    kind: "slow_lead",
    title: "Заявку не взяли",
    when: "Новую заявку никто не взял в работу",
    then: ["Напоминание в Telegram"],
    settings: { minutes: 15, recipients: "team" },
    defaults: { minutes: 15, recipients: "team" },
    stats: { done_30d: 1, waiting: 0 },
  }),
];

function step(id: string): Step {
  return {
    id,
    chain: "back_in_stock",
    title: "Сообщить о поступлении",
    summary: "Розы",
    status: "needs_owner",
    reason: null,
    due_at: "2026-12-27T10:00:00Z",
    done_at: null,
    customer: null,
    link: null,
    message: "Розы снова в наличии",
  };
}

function ok(data: unknown) {
  return { data, response: new Response(null, { status: 200 }) } as never;
}

function renderTab() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <ChainsTab />
    </SWRConfig>,
  );
}

describe("ChainsTab", () => {
  beforeEach(() => {
    nav.params = new URLSearchParams();
    nav.replace.mockReset();
    session.isOwner = true;
    session.demo = false;
    vi.mocked(api.PUT).mockReset();
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve(
        ok(path === "/chains" ? chains : { items: [step("a"), step("b")], total: 2 }),
      )) as never);
  });

  it("группирует цепочки по источнику события и рисует путь", async () => {
    renderTab();

    const products = await screen.findByRole("region", { name: "Товары" });
    const path = within(products).getByRole("list", { name: "Цепочка «Товар снова в наличии»" });
    expect(within(path).getByRole("heading", { name: "Товар снова в наличии" })).toBeVisible();
    expect(within(path).getByText("решаете вы")).toBeInTheDocument();
    expect(path.querySelector("[data-line]")).toHaveAttribute("data-line", "on");
    expect(within(products).getByText("За 30 дней сработала 12 раз")).toBeInTheDocument();
    expect(within(products).getByRole("link", { name: "Ждёт вас: 2" })).toHaveAttribute(
      "href",
      "/services?tab=log&chain=back_in_stock&status=needs_owner",
    );
    expect(
      screen.getByRole("region", { name: "Покупатели и заявки" }).querySelectorAll("[data-chain]"),
    ).toHaveLength(2);
    expect(screen.queryByRole("region", { name: "Запись" })).not.toBeInTheDocument();
  });

  it("обрывает линию там, где не хватает канала, и ведёт его подключить", async () => {
    renderTab();

    const path = await screen.findByRole("list", { name: "Цепочка «После покупки»" });
    const links = within(path).getAllByRole("link", { name: "Подключить канал" });
    expect(links[0]).toHaveAttribute("href", "/channels");
    expect(path.querySelectorAll("[data-line]")).toHaveLength(1);
    expect(path.querySelector("[data-line]")).toHaveAttribute("data-line", "off");
    expect(screen.getByText("Пока не срабатывала")).toBeInTheDocument();
  });

  it("включает цепочку переключателем в строке", async () => {
    const user = userEvent.setup();
    vi.mocked(api.PUT).mockResolvedValue(ok({ ...chains[1], enabled: true }));
    renderTab();

    const toggle = await screen.findByRole("switch", { name: /После покупки/ });
    expect(toggle).toHaveTextContent("Выключена");
    await user.click(toggle);

    expect(api.PUT).toHaveBeenCalledWith("/chains/{kind}", {
      params: { path: { kind: "after_purchase" } },
      body: { enabled: true },
    });
  });

  it("раскрывает настройки по адресу, проверяет числа и сохраняет", async () => {
    nav.params = new URLSearchParams("chain=after_purchase");
    const user = userEvent.setup();
    vi.mocked(api.PUT).mockImplementation(((_: string, init: { body: { settings: object } }) =>
      Promise.resolve(ok({ ...chains[1], settings: init.body.settings }))) as never);
    renderTab();

    const form = await screen.findByRole("form", { name: "Настройки цепочки «После покупки»" });
    expect(within(form).getByText(/пишет покупателям от имени магазина/)).toBeInTheDocument();
    const days = within(form).getByRole("textbox", { name: "Попросить отзыв через" });
    await user.clear(days);
    await user.type(days, "90");
    await user.click(within(form).getByRole("button", { name: "Сохранить" }));
    expect(await within(form).findByText("Укажите целое число от 0 до 60.")).toBeInTheDocument();
    expect(api.PUT).not.toHaveBeenCalled();

    await user.clear(days);
    await user.type(days, "5");
    await user.click(within(form).getByRole("radio", { name: /Отправлять самому/ }));
    expect(within(form).getByText(/уходят без вашей проверки/)).toBeInTheDocument();
    await user.click(within(form).getByRole("button", { name: "Сохранить" }));

    expect(api.PUT).toHaveBeenCalledWith("/chains/{kind}", {
      params: { path: { kind: "after_purchase" } },
      body: {
        settings: { tag: true, review_days: 5, review_text: "Спасибо за покупку!", mode: "auto" },
      },
    });
  });

  it("менеджер видит цепочки и настройки, но не меняет их", async () => {
    session.isOwner = false;
    nav.params = new URLSearchParams("chain=slow_lead");
    renderTab();

    expect(await screen.findByRole("switch", { name: /Заявку не взяли/ })).toBeDisabled();
    const form = screen.getByRole("form", { name: "Настройки цепочки «Заявку не взяли»" });
    expect(within(form).getByRole("textbox", { name: /Напомнить/ })).toBeDisabled();
    expect(within(form).queryByRole("button", { name: "Сохранить" })).not.toBeInTheDocument();
    expect(
      within(form).getByText("Цепочки включает и настраивает владелец магазина."),
    ).toBeVisible();
  });

  it("в демо только показывает", async () => {
    session.demo = true;
    renderTab();
    expect(await screen.findByRole("switch", { name: /Товар снова в наличии/ })).toBeDisabled();
  });

  it("показывает ошибку загрузки с повтором", async () => {
    vi.mocked(api.GET).mockImplementation((() =>
      Promise.resolve({
        error: { detail: "internal" },
        response: new Response(null, { status: 500 }),
      })) as never);
    renderTab();
    expect(await screen.findByRole("button", { name: "Попробовать снова" })).toBeInTheDocument();
  });

  it("с правками настроек сворачивает цепочку только после вопроса", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    nav.params = new URLSearchParams("chain=back_in_stock");
    renderTab();
    const collapse = await screen.findByRole("button", { name: "Свернуть" });
    await user.type(screen.getAllByRole("textbox")[0], " Ждём вас!");
    await user.click(collapse);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(nav.replace).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    await user.click(collapse);
    expect(nav.replace).toHaveBeenCalledTimes(1);
    confirm.mockRestore();
  });
});
