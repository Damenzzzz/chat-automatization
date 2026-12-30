import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { TendersView } from "./view";

const navigation = vi.hoisted(() => ({ params: new URLSearchParams(), push: vi.fn() }));
const session = vi.hoisted(() => ({ isOwner: true }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => navigation.params,
  useRouter: () => ({ push: navigation.push, replace: navigation.push }),
}));
vi.mock("@/components/shell/session", () => ({ useSession: () => session }));
vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
}));

const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) }) as never;
const EMPTY_LIST = {
  items: [],
  total: 0,
  counts: { new: 0, watching: 0, preparing: 0, submitted: 0, won: 0, lost: 0, skipped: 0 },
};
const TENDER = {
  id: "t1",
  source: "goszakup",
  portal: "goszakup",
  title: "Бумага офисная А4",
  lot_number: "123-ЗЦП1",
  announce_number: "777-1",
  customer_name: "Акимат",
  customer_bin: "123456789012",
  amount_kzt: 1_000_000,
  deadline_at: "2099-01-01T13:00:00Z",
  stage: "preparing",
  our_price_kzt: 1_100_000,
  cost_kzt: 935_000,
  search_id: null,
  url: "https://goszakup.gov.kz/ru/announce/index/777",
  created_at: "2026-12-20T10:00:00Z",
  description: "Бумага для принтера",
  quantity: "100.000",
  kato: ["751110000"],
  place: null,
  method: "Запрос ценовых предложений",
  portal_status: "Опубликован",
  published_at: null,
  files: [],
  note: null,
  checklist: [],
  analysis: null,
  search_name: null,
  updated_at: "2026-12-20T10:00:00Z",
  calc: null,
  result_amount_kzt: null,
  loss_reason: null,
  decided_at: null,
  documents: [],
};

function routes(map: Record<string, unknown>) {
  vi.mocked(api.GET).mockImplementation(((path: string) => ok(map[path])) as never);
}

function renderView() {
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <TendersView />
    </SWRConfig>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  navigation.params = new URLSearchParams();
  session.isOwner = true;
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
});

it("без токена и поисков подсказывает, что делать, и оставляет ручное добавление", async () => {
  routes({
    "/tenders/source": { connected: false, portal: "goszakup", checked_at: null, analysis: false },
    "/tenders/searches": [],
    "/tenders": EMPTY_LIST,
  });

  renderView();

  expect(screen.getByRole("heading", { level: 1, name: "Закупки" })).toBeInTheDocument();
  expect(await screen.findByText(/Автопоиск по goszakup.gov.kz пока не подключён/)).toBeVisible();
  expect(await screen.findByText("Пока нечего искать")).toBeVisible();
  expect(screen.getByText("Лотов пока нет")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Проверить сейчас" })).not.toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Добавить лот" }));
  const dialog = await screen.findByRole("dialog", { name: "Лот с другой площадки" });
  await userEvent.click(within(dialog).getByRole("button", { name: "Добавить лот" }));
  expect(within(dialog).getByText("Напишите, что закупают — от трёх букв.")).toBeVisible();
  expect(api.POST).not.toHaveBeenCalled();
});

it("менеджер видит поиски, но не меняет их", async () => {
  session.isOwner = false;
  routes({
    "/tenders/source": { connected: true, portal: "goszakup", checked_at: null, analysis: true },
    "/tenders/searches": [],
    "/tenders": EMPTY_LIST,
  });

  renderView();

  expect(await screen.findByText("Поиски добавляет владелец магазина.")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Добавить поиск" })).not.toBeInTheDocument();
});

it("владелец добавляет поиск словами через запятую", async () => {
  routes({
    "/tenders/source": { connected: true, portal: "goszakup", checked_at: null, analysis: true },
    "/tenders/searches": [],
    "/tenders": EMPTY_LIST,
  });
  vi.mocked(api.POST).mockResolvedValue(ok({ id: "s1" }));

  renderView();
  await userEvent.click(await screen.findByRole("button", { name: "Добавить поиск" }));
  const dialog = await screen.findByRole("dialog", { name: "Новый поиск" });
  await userEvent.type(within(dialog).getByLabelText("Название"), "Бумага");
  await userEvent.type(within(dialog).getByLabelText("Что вы продаёте"), "бумага, картон, бумага");
  await userEvent.click(within(dialog).getByRole("button", { name: "Добавить поиск" }));

  expect(api.POST).toHaveBeenCalledWith("/tenders/searches", {
    body: expect.objectContaining({ name: "Бумага", keywords: ["бумага", "картон"] }),
  });
});

it("карточка считает маржу и предупреждает о цене выше суммы лота", async () => {
  navigation.params = new URLSearchParams("id=t1");
  routes({
    "/tenders/source": { connected: true, portal: "goszakup", checked_at: null, analysis: false },
    "/tenders/{tender_id}": TENDER,
    "/tenders/{tender_id}/products": [
      { id: "p1", name: "Бумага SvetoCopy", sku: "SC", price: 2400, stock: 0 },
    ],
  });

  renderView();

  expect(await screen.findByRole("heading", { level: 1, name: "Бумага офисная А4" })).toBeVisible();
  expect(screen.getByText(/Маржа: 165\s000\s₸, 15 %/)).toBeVisible();
  expect(screen.getByText(/выше суммы лота на 100\s000\s₸/)).toBeVisible();
  expect(screen.getByRole("button", { name: /Разобрать/ })).toBeDisabled();
  expect(screen.getByText(/Разбор недоступен/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Открыть на площадке" })).toHaveAttribute(
    "rel",
    "noopener noreferrer",
  );
  expect(await screen.findByText(/нет в наличии/)).toBeVisible();
});

it("говорит, что лота нет, если ссылка устарела", async () => {
  navigation.params = new URLSearchParams("id=t-404");
  vi.mocked(api.GET).mockImplementation(((path: string) =>
    path === "/tenders/{tender_id}"
      ? { error: { detail: "tender_not_found" }, response: new Response(null, { status: 404 }) }
      : ok(null)) as never);
  renderView();
  expect(await screen.findByText("Такого лота нет")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Все лоты" })).toHaveAttribute("href", "/tenders");
});

it("поле поиска идёт за адресом", () => {
  routes({
    "/tenders/source": { connected: true, portal: "goszakup", checked_at: null, analysis: false },
    "/tenders/searches": [],
    "/tenders": EMPTY_LIST,
  });
  const view = () => (
    <SWRConfig value={{ provider: () => new Map() }}>
      <TendersView />
    </SWRConfig>
  );
  navigation.params = new URLSearchParams("q=бумага");
  const { rerender } = render(view());
  const field = screen.getByPlaceholderText("Название, заказчик или номер");
  expect(field).toHaveValue("бумага");
  navigation.params = new URLSearchParams();
  rerender(view());
  expect(field).toHaveValue("");
});
