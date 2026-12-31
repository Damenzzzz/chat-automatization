import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { AppShell } from "./app-shell";

const { role, path, replace } = vi.hoisted(() => ({
  role: { current: "owner" },
  path: { current: "/overview" },
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => path.current,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace }),
}));

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("./inbox-stream", () => ({ InboxStream: () => null }));

function renderShell() {
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AppShell>Содержимое страницы</AppShell>
    </SWRConfig>,
  );
}

describe("AppShell", () => {
  let newLeads: number;

  beforeEach(() => {
    role.current = "owner";
    path.current = "/overview";
    replace.mockReset();
    vi.mocked(api.GET).mockClear();
    newLeads = 0;
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    vi.mocked(api.GET).mockImplementation(async (path) => {
      const data = {
        "/me": { role: role.current },
        "/shop": { name: "Мой магазин", bot_paused: false },
        "/leads": { items: [], counts: { new: newLeads } },
        "/conversations": { items: [], counts: { waiting: 0 } },
      }[path as string];
      return { data, response: new Response(null, { status: 200 }) } as never;
    });
  });

  it("группирует разделы для владельца и отмечает текущую страницу", async () => {
    renderShell();
    const nav = screen.getByRole("navigation", { name: "Разделы кабинета" });
    const daily = within(nav).getByRole("list", { name: "Каждый день" });
    const bot = within(nav).getByRole("list", { name: "Бот" });
    const shop = screen.getByRole("navigation", { name: "Магазин" });

    expect(
      within(daily)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Сегодня", "Диалоги", "Заявки", "Запись", "Покупатели"]);
    expect(
      within(within(nav).getByRole("list", { name: "Новые продажи" }))
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Рассылки", "Посты", "Закупки"]);
    expect(
      within(daily).getByRole("link", { name: "Сегодня", current: "page" }),
    ).toBeInTheDocument();
    await within(bot).findByRole("link", { name: "Каналы" });
    expect(
      within(bot)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Сборка бота", "Товары", "База знаний", "Каналы", "Автоматизации", "Интеграции"]);
    expect(
      within(shop)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Баланс", "Настройки"]);
    expect(within(nav).queryByRole("list", { name: "Команда Satushy" })).toBeNull();
    const tabs = screen.getByRole("navigation", { name: "Быстрые разделы" });
    expect(within(tabs).queryByRole("link", { name: "Покупатели" })).toBeNull();
  });

  it("держит скрытые подписи внутри рамки: документ на компьютере не листается", () => {
    renderShell();
    const box = document.querySelector("[data-page-scroll]");
    expect(box).toHaveClass("relative", "lg:h-svh", "lg:overflow-y-auto", "lg:overscroll-none");
  });

  it("скрывает закрытые разделы от менеджера", async () => {
    role.current = "manager";
    renderShell();
    const nav = screen.getByRole("navigation", { name: "Разделы кабинета" });
    await screen.findAllByText("Мой магазин");

    expect(within(nav).queryByRole("link", { name: "Каналы" })).toBeNull();
    expect(within(nav).queryByRole("link", { name: "Интеграции" })).toBeNull();
    const shop = screen.getByRole("navigation", { name: "Магазин" });
    expect(within(shop).queryByRole("link", { name: /Баланс/ })).toBeNull();
    expect(within(shop).getByRole("link", { name: "Настройки" })).toBeInTheDocument();
    expect(within(nav).queryByRole("list", { name: "Команда Satushy" })).toBeNull();
    const tabs = screen.getByRole("navigation", { name: "Быстрые разделы" });
    expect(within(tabs).queryByRole("link", { name: "Покупатели" })).toBeNull();
  });

  it("берёт число новых заявок из счётчика API в обоих меню", async () => {
    newLeads = 73;
    renderShell();
    const sidebar = screen.getByRole("navigation", { name: "Разделы кабинета" });
    const tabs = screen.getByRole("navigation", { name: "Быстрые разделы" });
    const name = /заявки.*новые заявки.*73/i;

    expect(await within(sidebar).findByRole("link", { name })).toBeInTheDocument();
    expect(within(tabs).getByRole("link", { name })).toBeInTheDocument();
    expect(api.GET).toHaveBeenCalledWith("/leads", {
      params: { query: { status: "new", limit: 1 } },
    });
  });

  it("администратору показывает только раздел команды и не трогает закрытые данные магазина", async () => {
    role.current = "admin";
    path.current = "/admin";
    renderShell();
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Ещё" }));
    const menu = screen.getByRole("dialog", { name: "Меню" });
    const nav = within(menu).getByRole("navigation", { name: "Разделы кабинета" });
    const admin = await within(nav).findByRole("list", { name: "Команда Satushy" });

    expect(
      within(nav)
        .getAllByRole("list")
        .map(
          (list) =>
            document.getElementById(list.getAttribute("aria-labelledby") ?? "")?.textContent,
        ),
    ).toEqual(["Команда Satushy"]);
    expect(screen.queryByText("Бот отвечает")).not.toBeInTheDocument();
    expect(api.GET).not.toHaveBeenCalledWith("/conversations", expect.anything());
    expect(api.GET).not.toHaveBeenCalledWith("/leads", expect.anything());
    expect(replace).not.toHaveBeenCalled();
    expect(within(admin).getByRole("link", { name: "Администрирование" })).toHaveAttribute(
      "href",
      "/admin",
    );
  });

  it("администратора со страницы магазина переводит в админку", async () => {
    role.current = "admin";
    renderShell();
    await vi.waitFor(() => expect(replace).toHaveBeenCalledWith("/admin"));
    expect(screen.queryByText("Содержимое страницы")).not.toBeInTheDocument();
  });

  it.each(["owner", "manager", "admin"])(
    "показывает в палитре те же разделы для роли %s",
    async (current) => {
      role.current = current;
      renderShell();
      await screen.findAllByText("Мой магазин");

      const nav = screen.getByRole("navigation", { name: "Разделы кабинета" });
      const pinned = screen.queryByRole("navigation", { name: "Магазин" });
      const labels = [nav, ...(pinned ? [pinned] : [])]
        .flatMap((part) => within(part).getAllByRole("link"))
        .map((link) => link.textContent);
      await userEvent.setup().keyboard("{Meta>}k{/Meta}");

      const palette = screen.getByRole("dialog", { name: "Поиск по кабинету" });
      const options = within(palette)
        .getAllByRole("option")
        .map((option) => option.textContent);
      if (current === "admin") {
        expect(options).toEqual(labels);
        return;
      }
      const firstAction = current === "manager" ? "Загрузить новый прайс" : "Пополнить баланс";

      expect(options.slice(0, options.indexOf(firstAction))).toEqual(labels);
      expect(options.includes("Пополнить баланс")).toBe(current !== "manager");
    },
  );

  it("сбой фонового обновления не убирает открытую страницу", async () => {
    renderShell();
    await screen.findAllByText("Мой магазин");
    vi.mocked(api.GET).mockResolvedValue({
      response: new Response(null, { status: 500 }),
    } as never);

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 60_000 });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    vi.useRealTimers();

    expect(screen.getByText("Содержимое страницы")).toBeInTheDocument();
    expect(screen.queryByText("Попробовать снова")).toBeNull();
  });

  it("говорит, если выйти не получилось, и даёт повторить", async () => {
    const user = userEvent.setup();
    const request = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
    vi.stubGlobal("fetch", request);
    renderShell();
    const [button] = await screen.findAllByRole("button", { name: "Выйти" });
    await user.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("Выйти не получилось");
    request.mockResolvedValue(new Response(null, { status: 503 }));
    await user.click(button);
    expect(request).toHaveBeenCalledTimes(2);
    expect(button).toBeEnabled();
    vi.unstubAllGlobals();
  });
});
