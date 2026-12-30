import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FormFooter } from "@/components/ui/form-footer";
import { api } from "@/lib/api/client";

import { CommandPalette } from "./command-palette";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("./session", () => ({ useSession: () => ({ isOwner: true, isAdmin: false }) }));

beforeEach(() => {
  push.mockReset();
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
  const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) });
  vi.mocked(api.GET).mockImplementation((async (path: string) => {
    if (path === "/products")
      return ok({ items: [{ id: "p1", name: "Пион белый", sku: "P-1", price: 15000 }] });
    if (path === "/customers")
      return ok({
        items: [{ id: "c1", name: "Айгерим", phone: "+77010000000", last_conversation_id: "d7" }],
      });
    if (path === "/leads")
      return ok({
        items: [
          {
            id: "l1",
            number: "ab12cd34",
            contact_name: "Нурлан",
            contact_phone: null,
            total_kzt: 9000,
          },
        ],
      });
    return ok({ items: [] });
  }) as never);
});

describe("CommandPalette", () => {
  it("группирует разделы как в меню и без запроса не ходит в api", async () => {
    render(<CommandPalette />);
    await userEvent.keyboard("{Meta>}k{/Meta}");
    const palette = screen.getByRole("dialog", { name: "Поиск по кабинету" });
    expect(within(palette).getByText("Каждый день")).toBeInTheDocument();
    expect(within(palette).getByRole("option", { name: "Сегодня" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(api.GET).not.toHaveBeenCalled();
  });

  it("находит товар, покупателя и заявку и открывает выбранное клавишей Enter", async () => {
    const user = userEvent.setup();
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <CommandPalette />
      </SWRConfig>,
    );
    await user.keyboard("{Meta>}k{/Meta}");
    await user.type(screen.getByRole("combobox", { name: "Что найти" }), "пи");

    const product = await screen.findByRole("option", { name: /Пион белый/ });
    expect(product).toHaveTextContent("15 000");
    expect(screen.getByRole("option", { name: /Айгерим/ })).toBeInTheDocument();

    expect(screen.getByRole("option", { name: /Заявка № ab12cd34/ })).toHaveTextContent("9 000");

    await user.keyboard("{ArrowDown}{Enter}");
    expect(push).toHaveBeenCalledWith("/customers?id=c1");
  });

  it("ведёт прямо к товару и заявке", async () => {
    const user = userEvent.setup();
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <CommandPalette />
      </SWRConfig>,
    );
    await user.keyboard("{Meta>}k{/Meta}");
    await user.type(screen.getByRole("combobox", { name: "Что найти" }), "пи");
    await user.click(await screen.findByRole("option", { name: /Пион белый/ }));
    expect(push).toHaveBeenCalledWith("/products?id=p1");

    await user.keyboard("{Meta>}k{/Meta}");
    await user.type(screen.getByRole("combobox", { name: "Что найти" }), "пи");
    await user.click(await screen.findByRole("option", { name: /Заявка № ab12cd34/ }));
    expect(push).toHaveBeenCalledWith("/leads?id=l1");
  });

  function open() {
    render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <CommandPalette />
      </SWRConfig>,
    );
    fireEvent.keyDown(window, { key: "л", code: "KeyK", metaKey: true });
    return screen.getByRole("combobox", { name: "Что найти" });
  }

  it("открывается и в русской раскладке", () => {
    open();
    expect(screen.getByRole("dialog", { name: "Поиск по кабинету" })).toBeVisible();
  });

  it("на быстрый Enter открывает набранный раздел, а не первый в меню", async () => {
    const user = userEvent.setup();
    await user.type(open(), "настройки{Enter}");
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/settings");
  });

  it("на быстрый Enter дожидается товара и открывает его", async () => {
    const user = userEvent.setup();
    await user.type(open(), "пион{Enter}");
    expect(push).not.toHaveBeenCalled();
    await waitFor(() => expect(push).toHaveBeenCalledWith("/products?id=p1"));
    expect(push).toHaveBeenCalledTimes(1);
  });

  it("не уходит со страницы с правками без согласия", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    render(
      <form>
        <FormFooter dirty busy={false} />
      </form>,
    );
    await user.type(open(), "настройки{Enter}");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
    confirm.mockRestore();
  });
});
