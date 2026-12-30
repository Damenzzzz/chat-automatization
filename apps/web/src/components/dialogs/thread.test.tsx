import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig, useSWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { Thread } from "./thread";

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn() } }));
vi.mock("next/navigation", async () =>
  (await import("@/test/navigation")).navigationModule("/dialogs"),
);
vi.mock("@/components/shell/session", () => ({
  useSession: () => ({ me: { user_id: "u-1", role: "owner", demo: false }, isOwner: true }),
}));

const LEAD = {
  id: "lead-1",
  number: "lead0001",
  conversation_id: "conv-1",
  customer_id: "cust-1",
  appointment_id: "visit-1",
  items: [{ name: "Пионы", qty: 5, price: 5000 }],
  total_kzt: 25000,
  contact_name: "Айгерим",
  contact_phone: null,
  address: null,
  delivery_at: null,
  delivery_note: null,
  comment: null,
  status: "new",
  assignee_id: null,
  assignee_name: null,
  cancel_reason: null,
  remind_at: null,
  note: null,
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:00:00Z",
};

const DETAIL = {
  id: "conv-1",
  channel: "telegram",
  channel_name: null,
  customer_name: "Айгерим",
  customer_phone: null,
  mode: "bot",
  status: "open",
  paused_reason: null,
  last_message_at: "2026-12-20T10:00:00Z",
  preview: null,
  preview_role: null,
  waiting: false,
  lead_status: "new",
  assignee_id: null,
  assignee_name: null,
  tags: [],
  helpful: null as boolean | null,
  rated_at: null as string | null,
  messages: [],
  leads: [LEAD],
  appointments: [
    {
      id: "visit-1",
      starts_at: "2026-12-28T10:00:00Z",
      service_name: "Маникюр",
      staff_name: "Дана",
      status: "booked",
      lead_id: "lead-1",
    },
  ],
  customer: {
    id: "cust-1",
    name: "Айгерим",
    phone: null,
    channel: "telegram",
    lang: "ru",
    note: null,
    tags: [],
    marketing_opt_out: false,
    marketing_opt_out_at: null,
    first_seen_at: "2026-12-01T10:00:00Z",
    dialogs: 1,
    leads: [{ id: "lead-1", status: "new", total_kzt: 25000, created_at: LEAD.created_at }],
  },
};

function renderThread(id = "conv-1") {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <Thread id={id} />
    </SWRConfig>,
  );
}

describe("Thread", () => {
  beforeEach(() => {
    vi.mocked(api.GET).mockReset();
  });

  it("ведёт из диалога к заявке, визиту и карточке покупателя", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve({
        data: path === "/conversations/{conversation_id}" ? DETAIL : [],
        response: new Response(null, { status: 200 }),
      })) as never);
    renderThread();

    const aside = await screen.findByRole("complementary", { name: "Покупатель" });
    expect(within(aside).getByRole("link", { name: "Заявка № lead0001" })).toHaveAttribute(
      "href",
      "/leads?id=lead-1",
    );
    expect(within(aside).getByRole("link", { name: "Визит по заявке" })).toHaveAttribute(
      "href",
      "/schedule?id=visit-1",
    );
    expect(within(aside).getByRole("link", { name: /Маникюр, Дана/ })).toHaveAttribute(
      "href",
      "/schedule?id=visit-1",
    );
    expect(within(aside).getByRole("link", { name: "Вся история покупателя" })).toHaveAttribute(
      "href",
      "/customers?id=cust-1",
    );
  });

  it.each([
    [true, "Покупатель: ответ помог"],
    [false, "Покупатель: ответ не помог"],
  ])("показывает оценку покупателя: %s", async (helpful, text) => {
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve({
        data:
          path === "/conversations/{conversation_id}"
            ? { ...DETAIL, helpful, rated_at: "2026-12-20T11:00:00Z" }
            : [],
        response: new Response(null, { status: 200 }),
      })) as never);
    renderThread();

    const aside = await screen.findByRole("complementary", { name: "Покупатель" });
    expect(within(aside).getByText(text)).toBeInTheDocument();
  });

  it("показывает фото покупателя с подписью и объясняет, если его нет", async () => {
    const photo = { id: "ph-1", alt: "Фото: букет роз", shot: "receipt", width: 800, height: 600 };
    const message = (id: string, content: string | null, photos: unknown[]) => ({
      ...{ id, role: "customer", content, voice: false, cards: [], steps: [], photos },
      created_at: "2026-12-20T10:00:00Z",
      delivered: null,
    });
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve({
        data:
          path === "/conversations/{conversation_id}"
            ? {
                ...DETAIL,
                messages: [
                  message("m-1", "Есть такой?", [{ ...photo, problem: null }]),
                  message("m-2", null, [{ ...photo, id: null, problem: "expired" }]),
                ],
              }
            : [],
        response: new Response(null, { status: 200 }),
      })) as never);
    renderThread();

    const image = await screen.findByAltText("Фото: букет роз");
    expect(image).toHaveAttribute("src", "/api/conversations/conv-1/photos/ph-1");
    expect(image).toHaveStyle({ aspectRatio: "800 / 600", width: "427px" });
    expect(screen.getByText("Есть такой?")).toBeInTheDocument();
    expect(screen.getByText(/Похоже на чек/)).toBeInTheDocument();
    expect(screen.getByText("Фото удалено: срок хранения вышел")).toBeInTheDocument();
    expect(screen.queryByText("Без текста")).toBeNull();
    fireEvent.error(image);
    expect(screen.getByText("Фото не открылось")).toBeInTheDocument();
  });

  it("держится последнего сообщения, пока сотрудник не листает выше", async () => {
    let grow = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(run: () => void) {
          grow = run;
        }
        observe() {}
        disconnect() {}
      },
    );
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve({
        data: path === "/conversations/{conversation_id}" ? DETAIL : [],
        response: new Response(null, { status: 200 }),
      })) as never);
    renderThread();
    const log = await screen.findByRole("log");
    let height = 900;
    Object.defineProperty(log, "scrollHeight", { get: () => height });
    Object.defineProperty(log, "clientHeight", { value: 400 });
    grow();
    expect(log.scrollTop).toBe(900);

    log.scrollTop = 100;
    fireEvent.scroll(log);
    height = 1200;
    grow();
    expect(log.scrollTop).toBe(100);
    vi.unstubAllGlobals();
  });

  it("не пишет об оценке, если её не было", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve({
        data: path === "/conversations/{conversation_id}" ? DETAIL : [],
        response: new Response(null, { status: 200 }),
      })) as never);
    renderThread();

    await screen.findByRole("complementary", { name: "Покупатель" });
    expect(screen.queryByText(/ответ (не )?помог/)).not.toBeInTheDocument();
  });

  it("говорит, что диалога нет, если ссылка устарела", async () => {
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve(
        path === "/conversations/{conversation_id}"
          ? {
              error: { detail: "conversation_not_found" },
              response: new Response(null, { status: 404 }),
            }
          : { data: [], response: new Response(null, { status: 200 }) },
      )) as never);
    renderThread("gone");

    expect(await screen.findByText("Такого диалога нет")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Все диалоги" })).toHaveAttribute("href", "/dialogs");
  });

  it("не теряет начатый ответ, когда фоновое обновление не удалось", async () => {
    let broken = false;
    vi.mocked(api.GET).mockImplementation(((path: string) =>
      Promise.resolve(
        path !== "/conversations/{conversation_id}"
          ? { data: [], response: new Response(null, { status: 200 }) }
          : broken
            ? { response: new Response(null, { status: 500 }) }
            : { data: DETAIL, response: new Response(null, { status: 200 }) },
      )) as never);
    let refresh: () => Promise<unknown> = async () => {};
    function Refresh() {
      const { mutate } = useSWRConfig();
      refresh = () => mutate("/conversations/conv-1");
      return null;
    }
    render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <Refresh />
        <Thread id="conv-1" />
      </SWRConfig>,
    );
    const field = await screen.findByLabelText("Ваш ответ покупателю");
    await userEvent.type(field, "Пионы привезём к шести");

    broken = true;
    await act(async () => void (await refresh().catch(() => {})));

    expect(screen.getByLabelText("Ваш ответ покупателю")).toHaveValue("Пионы привезём к шести");
  });

  it("хранит начатый ответ у своего диалога", async () => {
    vi.mocked(api.GET).mockImplementation(((
      path: string,
      options: { params: { path: { conversation_id: string } } },
    ) =>
      Promise.resolve({
        data:
          path === "/conversations/{conversation_id}"
            ? { ...DETAIL, id: options.params.path.conversation_id }
            : [],
        response: new Response(null, { status: 200 }),
      })) as never);
    const cache = new Map();
    const view = (id: string) => (
      <SWRConfig value={{ provider: () => cache, shouldRetryOnError: false }}>
        <Thread key={id} id={id} listHref="/dialogs?filter=human" />
      </SWRConfig>
    );
    const { rerender } = render(view("a"));
    await userEvent.type(await screen.findByLabelText("Ваш ответ покупателю"), "Привезём в пять");
    expect(screen.getByRole("link", { name: "К списку диалогов" })).toHaveAttribute(
      "href",
      "/dialogs?filter=human",
    );

    rerender(view("b"));
    expect(await screen.findByLabelText("Ваш ответ покупателю")).toHaveValue("");
    rerender(view("a"));
    const field = await screen.findByLabelText("Ваш ответ покупателю");
    expect(field).toHaveValue("Привезём в пять");
    await userEvent.clear(field);
  });
});
