import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import type { Step } from "./catalog";
import { StepLog } from "./step-log";

const nav = vi.hoisted(() => ({ params: new URLSearchParams("tab=log"), replace: vi.fn() }));
const session = vi.hoisted(() => ({ demo: false }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => nav.params,
  useRouter: () => ({ replace: nav.replace }),
  usePathname: () => "/services",
}));
vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn() } }));
vi.mock("@/components/shell/session", () => ({
  useSession: () => ({ isOwner: true, me: { demo: session.demo } }),
}));

function step(overrides: Partial<Step>): Step {
  return {
    id: "s1",
    chain: "back_in_stock",
    title: "Сообщить о поступлении",
    summary: "Розы «Эквадор»",
    status: "needs_owner",
    reason: null,
    due_at: "2026-12-27T10:00:00Z",
    done_at: null,
    customer: { id: "c1", name: "Айгерим" },
    link: { type: "product", id: "p1", href: "/products?id=p1" },
    message: "Здравствуйте! Розы снова в наличии.",
    ...overrides,
  };
}

const page = {
  items: [
    step({}),
    step({
      id: "s2",
      chain: "question_repeat",
      title: "Добавить ответ",
      summary: "Вопрос повторяется",
      status: "done",
      done_at: "2026-12-26T10:00:00Z",
      customer: null,
      link: { type: "unanswered", id: "u1", href: "/knowledge?question=u1" },
      message: null,
    }),
  ],
  total: 45,
};

function ok(data: unknown) {
  return { data, response: new Response(null, { status: 200 }) } as never;
}

function renderLog() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <StepLog />
    </SWRConfig>,
  );
}

describe("StepLog", () => {
  beforeEach(() => {
    nav.params = new URLSearchParams("tab=log");
    nav.replace.mockReset();
    session.demo = false;
    vi.mocked(api.POST).mockReset();
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve(
        ok(path === "/chains" ? [{ kind: "back_in_stock", title: "Товар снова в наличии" }] : page),
      )) as never);
  });

  it("показывает шаги со ссылками на запись и покупателя", async () => {
    renderLog();

    const list = await screen.findByRole("list", { name: "Шаги цепочек" });
    const rows = within(list).getAllByRole("listitem");
    expect(within(rows[0]).getByText("Ждёт вас")).toBeInTheDocument();
    expect(within(rows[0]).getByRole("link", { name: "Открыть товар" })).toHaveAttribute(
      "href",
      "/products?id=p1",
    );
    expect(within(rows[0]).getByRole("link", { name: "Айгерим" })).toHaveAttribute(
      "href",
      "/customers?id=c1",
    );
    expect(await within(rows[0]).findByText("Цепочка «Товар снова в наличии»")).toBeVisible();
    expect(within(rows[1]).getByRole("link", { name: "Ответить на вопрос" })).toHaveAttribute(
      "href",
      "/knowledge?question=u1",
    );
    expect(within(rows[1]).queryByRole("button", { name: "Отправить" })).not.toBeInTheDocument();
    expect(screen.getByText("1–2 из 45")).toBeInTheDocument();
  });

  it("отправляет поправленный текст и пропускает шаг", async () => {
    const user = userEvent.setup();
    vi.mocked(api.POST).mockResolvedValue(ok(step({ status: "done" })));
    renderLog();

    const field = await screen.findByRole("textbox", { name: "Сообщение для Айгерим" });
    await user.clear(field);
    await user.type(field, "Розы приехали, оформить?");
    await user.click(screen.getByRole("button", { name: "Отправить" }));
    expect(api.POST).toHaveBeenCalledWith("/chains/steps/{step_id}/approve", {
      params: { path: { step_id: "s1" } },
      body: { text: "Розы приехали, оформить?" },
    });

    await user.click(screen.getByRole("button", { name: "Пропустить: Сообщить о поступлении" }));
    expect(api.POST).toHaveBeenCalledWith("/chains/steps/{step_id}/dismiss", {
      params: { path: { step_id: "s1" } },
    });
  });

  it("не даёт отправить пустой текст", async () => {
    const user = userEvent.setup();
    renderLog();

    await user.clear(await screen.findByRole("textbox", { name: "Сообщение для Айгерим" }));
    expect(screen.getByRole("button", { name: "Отправить" })).toBeDisabled();
  });

  it("фильтрует по статусу и цепочке через адрес и листает страницы", async () => {
    nav.params = new URLSearchParams("tab=log&status=needs_owner&chain=back_in_stock");
    const user = userEvent.setup();
    renderLog();

    await screen.findByRole("list", { name: "Шаги цепочек" });
    expect(api.GET).toHaveBeenCalledWith("/chains/steps", {
      params: { query: { status: "needs_owner", chain: "back_in_stock", limit: 20, offset: 0 } },
    });
    await user.selectOptions(screen.getByRole("combobox", { name: "Что показать" }), "done");
    expect(nav.replace).toHaveBeenCalledWith("/services?tab=log&status=done&chain=back_in_stock", {
      scroll: false,
    });

    await user.click(screen.getByRole("button", { name: "Дальше" }));
    expect(api.GET).toHaveBeenCalledWith("/chains/steps", {
      params: { query: { status: "needs_owner", chain: "back_in_stock", limit: 20, offset: 20 } },
    });
  });

  it("в демо шаги видны без кнопок решения", async () => {
    session.demo = true;
    renderLog();
    await screen.findByRole("list", { name: "Шаги цепочек" });
    expect(screen.queryByRole("button", { name: "Отправить" })).not.toBeInTheDocument();
  });

  it("пустой журнал объясняет, что в нём появится", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve(ok(path === "/chains" ? [] : { items: [], total: 0 }))) as never);
    renderLog();
    expect(await screen.findByText("Журнал пока пуст")).toBeInTheDocument();
  });
});
