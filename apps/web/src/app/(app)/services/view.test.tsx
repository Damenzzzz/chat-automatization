import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { ServicesView, tabOf } from "./view";

const nav = vi.hoisted(() => ({ params: new URLSearchParams(), replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => nav.params,
  useRouter: () => ({ replace: nav.replace }),
  usePathname: () => "/services",
}));
vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn(), POST: vi.fn() } }));
vi.mock("@/components/shell/session", () => ({
  useSession: () => ({ isOwner: true, me: { demo: false }, shop: { bot_paused: false } }),
}));

const automations = [
  {
    kind: "digest",
    title: "Сводка за день",
    description: "Раз в день присылает итоги.",
    enabled: false,
    settings: {
      hour: 9,
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      recipients: "owner",
      sections: ["dialogs"],
    },
    last_run_at: null,
    last_run: null,
    pending: 0,
  },
  {
    kind: "followup",
    title: "Возврат покупателя",
    description: "Напоминает покупателю о брошенном диалоге.",
    enabled: true,
    settings: { delay_hours: 24, mode: "approve", template: "" },
    last_run_at: null,
    last_run: null,
    pending: 2,
  },
];

function ok(data: unknown) {
  return { data, response: new Response(null, { status: 200 }) } as never;
}

function renderView() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <ServicesView />
    </SWRConfig>,
  );
}

describe("ServicesView", () => {
  beforeEach(() => {
    nav.params = new URLSearchParams();
    nav.replace.mockReset();
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve(ok(path === "/automations" ? automations : []))) as never);
  });

  it("делит автоматизации на группы и показывает переключатель в строке", async () => {
    nav.params = new URLSearchParams("tab=services");
    const user = userEvent.setup();
    renderView();

    const customer = await screen.findByRole("region", { name: "Для покупателя" });
    expect(within(customer).getByRole("heading", { name: "Возврат покупателя" })).toBeVisible();
    expect(within(customer).getByText("Ждут решения: 2")).toBeInTheDocument();
    const mine = screen.getByRole("region", { name: "Для вас" });
    const toggle = within(mine).getByRole("switch", {
      name: "Сводка за день: включить или выключить",
    });
    expect(toggle).toHaveAttribute("aria-checked", "false");

    await user.click(within(mine).getByRole("button", { name: "Настроить" }));
    expect(nav.replace).toHaveBeenCalledWith("/services?tab=services&service=digest", {
      scroll: false,
    });
  });

  it("раскрывает настройки автоматизации из адреса", async () => {
    nav.params = new URLSearchParams("service=digest");
    renderView();

    expect(await screen.findByRole("button", { name: "Свернуть" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.getByRole("button", { name: "Проверить без отправки" })).toBeInTheDocument();
  });

  it("по умолчанию открывает цепочки, а старая ссылка на сервис — вкладку сервисов", async () => {
    renderView();
    expect(screen.getByRole("link", { name: "Цепочки" })).toHaveAttribute("aria-current", "page");
    expect(await screen.findByText("Цепочек пока нет")).toBeInTheDocument();

    expect(tabOf(new URLSearchParams("service=followup"))).toBe("services");
    expect(tabOf(new URLSearchParams("tab=services"))).toBe("services");
    expect(tabOf(new URLSearchParams("tab=chains&service=followup"))).toBe("chains");
    expect(tabOf(new URLSearchParams("tab=unknown"))).toBe("chains");
  });

  it("с правками автоматизации сворачивает её только после вопроса", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    nav.params = new URLSearchParams("service=digest");
    renderView();
    const collapse = await screen.findByRole("button", { name: "Свернуть" });
    fireEvent.change(screen.getByLabelText(/Время|Когда|Во сколько/), {
      target: { value: "08:15" },
    });
    await user.click(collapse);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(nav.replace).not.toHaveBeenCalled();
    confirm.mockRestore();
  });
});
