import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { MarketingView } from "./view";

const pushMock = vi.fn();
const replaceMock = vi.fn();
let currentSearch = "";
const { session } = vi.hoisted(() => ({ session: { isOwner: true } }));

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    POST: vi.fn(),
    PATCH: vi.fn(),
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: replaceMock }),
  useSearchParams: () => new URLSearchParams(currentSearch),
}));

vi.mock("@/components/shell/session", () => ({
  useSession: () => session,
}));

function renderMarketing() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <MarketingView />
    </SWRConfig>,
  );
}

const CAMPAIGN = {
  id: "cmp-2",
  name: "Новинки декабря",
  body: "Здравствуйте, {имя}! У нас новинки.",
  lang: "ru",
  audience_filter: {
    tags: ["VIP"],
    channels: ["telegram"],
    last_contact_min_days: null,
    last_contact_max_days: 30,
    has_leads: null,
  },
  status: "sending",
  scheduled_at: null,
  sent_at: "2026-12-22T08:00:00Z",
  created_at: "2026-12-22T07:55:00Z",
  updated_at: "2026-12-22T08:00:00Z",
  quiet_hours_now: false,
  next_allowed_at: null,
  stats: {
    total: 10,
    pending: 2,
    sending: 0,
    sent: 6,
    failed: 1,
    skipped: 1,
    skip_reasons: { opt_out: 1 },
    replied_3d: 3,
    leads_3d: 2,
    leads_3d_total_kzt: 64000,
    opted_out: 1,
  },
};

describe("MarketingView", () => {
  const getMock = vi.mocked(api.GET);
  const postMock = vi.mocked(api.POST);

  beforeEach(() => {
    currentSearch = "";
    session.isOwner = true;
    getMock.mockReset();
    postMock.mockReset();
    pushMock.mockReset();
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
  });

  it("показывает список рассылок и скрывает создание от менеджера", async () => {
    session.isOwner = false;
    getMock.mockResolvedValue({
      data: {
        total: 1,
        items: [
          {
            id: "cmp-1",
            name: "Весенний привоз",
            lang: "ru",
            status: "done",
            scheduled_at: null,
            sent_at: "2026-12-20T10:00:00Z",
            created_at: "2026-12-20T09:00:00Z",
            total: 12,
            pending: 0,
            sent: 10,
            failed: 0,
            skipped: 2,
          },
        ],
      },
      response: new Response(null, { status: 200 }),
    } as never);

    renderMarketing();
    const table = await screen.findByRole("table", { name: "Список рассылок" });
    expect(within(table).getByText("Весенний привоз")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Новая рассылка" })).toBeNull();
  });

  it("проводит владельца через 3 шага, подтверждает число получателей и отправляет", async () => {
    const user = userEvent.setup();
    currentSearch = "mode=new";

    getMock.mockImplementation((path) => {
      if (path === "/templates") {
        return Promise.resolve({
          data: [],
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      if (path === "/conversations/tags") {
        return Promise.resolve({
          data: [{ tag: "VIP", count: 4 }],
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      if (path === "/products") {
        return Promise.resolve({
          data: {
            total: 1,
            items: [{ id: "prod-1", name: "Букет пионов", price: 32000 }],
          },
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      return Promise.resolve({
        data: { total: 0, items: [] },
        response: new Response(null, { status: 200 }),
      }) as never;
    });

    postMock.mockImplementation((path) => {
      if (path === "/campaigns/preview") {
        return Promise.resolve({
          data: {
            total_matched: 5,
            eligible: 3,
            skipped: 2,
            skip_reasons: { window_24h: 2 },
            by_channel: { telegram: 3 },
            sample_customer_name: "Айгерим",
            quiet_hours_now: false,
            next_allowed_at: null,
          },
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      if (path === "/campaigns/suggest-text") {
        return Promise.resolve({
          data: { text: "Здравствуйте, {имя}! Свежий «Букет пионов» — 32 000 ₸." },
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      if (path === "/campaigns/test-send") {
        return Promise.resolve({
          data: { sent: 1 },
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      if (path === "/campaigns") {
        return Promise.resolve({
          data: { id: "cmp-new" },
          response: new Response(null, { status: 201 }),
        }) as never;
      }
      return Promise.resolve({
        data: { id: "cmp-new", status: "sending" },
        response: new Response(null, { status: 200 }),
      }) as never;
    });

    renderMarketing();

    await user.type(screen.getByLabelText("Название рассылки"), "Свежие пионы");
    expect(
      await screen.findByText(/Прошло больше 23 часов с последнего сообщения покупателя/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Дальше: текст" }));
    await user.type(screen.getByLabelText("Повод"), "Новое поступление");
    await user.click(await screen.findByRole("button", { name: /Букет пионов/ }));
    await user.click(screen.getByRole("button", { name: "Предложить текст" }));
    expect(await screen.findByLabelText("Сообщение покупателю")).toHaveValue(
      "Здравствуйте, {имя}! Свежий «Букет пионов» — 32 000 ₸.",
    );

    await user.click(screen.getByRole("button", { name: "Дальше: проверка" }));
    expect(
      screen.getByText(/Здравствуйте, Айгерим! Свежий «Букет пионов» — 32 000 ₸\./),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Не хотите получать такие сообщения — напишите СТОП/),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Отправить себе" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Отправлено вам в Telegram");

    await user.click(screen.getByRole("button", { name: "Отправить рассылку" }));
    const modal = await screen.findByRole("dialog", { name: "Подтвердите отправку" });
    expect(within(modal).getByText("3 покупателям")).toBeInTheDocument();

    await user.click(within(modal).getByRole("button", { name: "Отправить 3 покупателям" }));
    expect(postMock).toHaveBeenCalledWith("/campaigns/{campaign_id}/send", {
      params: { path: { campaign_id: "cmp-new" } },
      body: { confirm: true, expected_recipients: 3 },
    });
    expect(pushMock).toHaveBeenCalledWith("/marketing?id=cmp-new");
  });

  it("показывает итоги кампании с честной подписью и позволяет остановить", async () => {
    const user = userEvent.setup();
    currentSearch = "id=cmp-2";
    getMock.mockResolvedValue({
      data: CAMPAIGN,
      response: new Response(null, { status: 200 }),
    } as never);
    postMock.mockResolvedValue({
      data: { ...CAMPAIGN, status: "cancelled" },
      response: new Response(null, { status: 200 }),
    } as never);

    renderMarketing();
    expect(await screen.findByText("Новинки декабря")).toBeInTheDocument();
    expect(screen.getByText("Ответили за 3 дня после рассылки")).toBeInTheDocument();
    expect(screen.getByText("Заявки за 3 дня после рассылки")).toBeInTheDocument();
    expect(screen.getByText("На сумму 64 000 ₸")).toBeInTheDocument();
    expect(screen.queryByText(/благодаря/i)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Остановить рассылку" }));
    const modal = await screen.findByRole("dialog", { name: "Остановить рассылку?" });
    await user.click(within(modal).getByRole("button", { name: "Остановить" }));

    expect(postMock).toHaveBeenCalledWith("/campaigns/{campaign_id}/cancel", {
      params: { path: { campaign_id: "cmp-2" } },
    });
  });

  it("предлагает одобренный шаблон тем, кто вне окна, и сохраняет его в рассылке", async () => {
    const user = userEvent.setup();
    currentSearch = "mode=new";
    const template = {
      id: "tpl-1",
      channel_id: "ch-1",
      channel_name: "Пион WhatsApp",
      title: "Новогодняя",
      name: "satushy_abc",
      lang: "ru",
      category: "MARKETING",
      body: "Здравствуйте, {имя}! Привезли ёлки.",
      status: "approved",
      rejection_reason: null,
      submitted: true,
      submitted_at: "2026-12-20T10:00:00Z",
      updated_at: "2026-12-20T10:00:00Z",
    };
    getMock.mockImplementation((path) => {
      if (path === "/templates") {
        return Promise.resolve({
          data: [template],
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      return Promise.resolve({
        data: path === "/conversations/tags" ? [] : { total: 0, items: [] },
        response: new Response(null, { status: 200 }),
      }) as never;
    });
    postMock.mockImplementation((path, init) => {
      if (path === "/campaigns/preview") {
        const withTemplate = Boolean(
          (init as { params?: { query?: { template_id?: string } } }).params?.query?.template_id,
        );
        return Promise.resolve({
          data: {
            total_matched: 3,
            eligible: withTemplate ? 3 : 1,
            skipped: withTemplate ? 0 : 2,
            skip_reasons: withTemplate ? {} : { window_24h: 2 },
            by_channel: { whatsapp: withTemplate ? 3 : 1 },
            sample_customer_name: "Айгерим",
            via_template: withTemplate ? 2 : 0,
            template_reachable: 2,
            quiet_hours_now: false,
            next_allowed_at: null,
          },
          response: new Response(null, { status: 200 }),
        }) as never;
      }
      return Promise.resolve({
        data: { id: "cmp-new", status: "sending" },
        response: new Response(null, { status: 201 }),
      }) as never;
    });

    renderMarketing();
    await user.type(screen.getByLabelText("Название рассылки"), "Ёлки");
    const select = await screen.findByLabelText("Шаблон для них");
    await user.selectOptions(select, "tpl-1");
    expect(await screen.findByText("Получат шаблон: 2")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Дальше: текст" }));
    await user.type(screen.getByLabelText("Сообщение покупателю"), "Привет, {{имя}! Ёлки.");
    await user.click(screen.getByRole("button", { name: "Дальше: проверка" }));
    expect(screen.getByText("Шаблон для тех, кто давно не писал")).toBeInTheDocument();
    expect(screen.getByText(/Meta берёт плату/)).toBeInTheDocument();
    expect(screen.getByText("Отписаться")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Отправить рассылку" }));
    const modal = await screen.findByRole("dialog", { name: "Подтвердите отправку" });
    await user.click(within(modal).getByRole("button", { name: "Отправить 3 покупателям" }));
    expect(postMock).toHaveBeenCalledWith(
      "/campaigns",
      expect.objectContaining({ body: expect.objectContaining({ template_id: "tpl-1" }) }),
    );
    expect(postMock).toHaveBeenCalledWith("/campaigns/{campaign_id}/send", {
      params: { path: { campaign_id: "cmp-new" } },
      body: { confirm: true, expected_recipients: 3 },
    });
  });

  it("переключает вкладку на шаблоны", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValue({
      data: { total: 0, items: [] },
      response: new Response(null, { status: 200 }),
    } as never);
    renderMarketing();
    await user.click(screen.getByRole("tab", { name: "Шаблоны WhatsApp" }));
    expect(replaceMock).toHaveBeenCalledWith("/marketing?tab=templates", { scroll: false });
  });

  it("говорит, что рассылки нет, если ссылка устарела", async () => {
    const user = userEvent.setup();
    currentSearch = "id=cmp-404";
    getMock.mockResolvedValue({
      error: { detail: "campaign_not_found" },
      response: new Response(null, { status: 404 }),
    } as never);
    renderMarketing();
    expect(await screen.findByText("Такой рассылки нет")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Все рассылки" }));
    expect(pushMock).toHaveBeenCalledWith("/marketing");
  });

  it("«Назад» из правки рассылки возвращает к ней, а не оставляет в мастере", async () => {
    const user = userEvent.setup();
    const cache = new Map();
    const view = () => (
      <SWRConfig value={{ provider: () => cache, shouldRetryOnError: false }}>
        <MarketingView />
      </SWRConfig>
    );
    getMock.mockImplementation(
      (path) =>
        Promise.resolve({
          data: path === "/campaigns/{campaign_id}" ? { ...CAMPAIGN, status: "draft" } : [],
          response: new Response(null, { status: 200 }),
        }) as never,
    );
    currentSearch = "id=cmp-2";
    const { rerender } = render(view());
    await user.click(await screen.findByRole("button", { name: "Изменить и отправить" }));
    expect(pushMock).toHaveBeenCalledWith("/marketing?mode=new");
    currentSearch = "mode=new";
    rerender(view());
    expect(screen.getByDisplayValue("Новинки декабря")).toBeInTheDocument();

    currentSearch = "id=cmp-2";
    rerender(view());
    expect(await screen.findByRole("button", { name: "Изменить и отправить" })).toBeInTheDocument();
    expect(screen.queryByDisplayValue("Новинки декабря")).toBeNull();
  });

  it("с набранной рассылкой переспрашивает перед уходом", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    getMock.mockResolvedValue({
      data: [],
      response: new Response(null, { status: 200 }),
    } as never);
    currentSearch = "mode=new";
    renderMarketing();
    const follow = vi.fn((event: MouseEvent) => event.preventDefault());
    const link = document.body.appendChild(document.createElement("a"));
    link.href = "/leads";
    link.addEventListener("click", follow);

    await user.click(link);
    expect(follow).toHaveBeenCalledTimes(1);
    await user.type(screen.getAllByRole("textbox")[0], "Скидка");
    await user.click(link);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(follow).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Все рассылки" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(pushMock).not.toHaveBeenCalled();
    link.remove();
    confirm.mockRestore();
  });
});
