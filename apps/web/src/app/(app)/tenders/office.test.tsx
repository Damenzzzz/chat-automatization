import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, expect, it, vi } from "vitest";

import { groupByDay, monthRange } from "@/components/tenders/deadlines";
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
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() },
  apiFetch: vi.fn(),
}));

const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) }) as never;
const SOURCE = { connected: true, portal: "goszakup", checked_at: null, analysis: true };
const ROW = {
  id: "t1",
  source: "manual",
  portal: "other",
  title: "Бумага офисная А4",
  lot_number: null,
  announce_number: "777-1",
  customer_name: "Акимат",
  amount_kzt: 20_000,
  deadline_at: "2099-01-10T13:00:00Z",
  stage: "preparing",
  our_price_kzt: null,
  search_id: null,
  url: null,
  created_at: "2026-12-20T10:00:00Z",
};
const TENDER = {
  ...ROW,
  description: null,
  customer_bin: null,
  quantity: null,
  kato: [],
  place: null,
  method: null,
  portal_status: null,
  published_at: null,
  files: [],
  cost_kzt: null,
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

it("расчёт по строкам показывает цену предложения и сохраняет строки", async () => {
  navigation.params = new URLSearchParams("id=t1");
  routes({
    "/tenders/source": SOURCE,
    "/tenders/{tender_id}": TENDER,
    "/tenders/{tender_id}/products": [],
    "/tenders/profile": null,
  });
  vi.mocked(api.PUT).mockResolvedValue(ok({ ...TENDER, calc: null }));

  renderView();
  const section = (await screen.findByRole("heading", { name: "Расчёт" })).closest("section")!;
  const scope = within(section);
  await userEvent.type(scope.getByLabelText("Наименование, строка 1"), "Бумага А4");
  const quantity = scope.getByLabelText("Количество, строка 1");
  await userEvent.clear(quantity);
  await userEvent.type(quantity, "10");
  await userEvent.type(scope.getByLabelText(/Закупочная цена за единицу/), "1500");
  await userEvent.type(scope.getByLabelText(/Доставка/), "3000");
  await userEvent.type(scope.getByLabelText(/Желаемая маржа/), "20");

  expect(scope.getByText("Цена предложения").nextSibling).toHaveTextContent(/22\s500\s₸/);
  expect(scope.getByText("Выше суммы лота на")).toBeVisible();
  expect(scope.getByText(/такую заявку заказчик не примет/)).toBeVisible();
  expect(scope.getByText(/заполните реквизиты компании/)).toBeVisible();

  await userEvent.click(scope.getByRole("button", { name: "Сохранить расчёт" }));
  expect(api.PUT).toHaveBeenCalledWith("/tenders/{tender_id}/calc", {
    params: { path: { tender_id: "t1" } },
    body: expect.objectContaining({
      lines: [expect.objectContaining({ name: "Бумага А4", quantity: "10", unit_cost_kzt: 1500 })],
      delivery_kzt: 3000,
      margin_percent: "20",
    }),
  });
});

it("разбор показывает цитату или просит проверить самому", async () => {
  navigation.params = new URLSearchParams("id=t1");
  routes({
    "/tenders/source": SOURCE,
    "/tenders/{tender_id}": {
      ...TENDER,
      analysis: {
        summary: "Нужна бумага",
        requirements: [
          { text: "Плотность 80 г/м²", quote: "плотность 80 г/м²", found: true },
          { text: "Белизна 146%", quote: null, found: false },
        ],
        documents: [],
        delivery: [],
        risks: [],
        missing: [],
      },
    },
    "/tenders/{tender_id}/products": [],
    "/tenders/profile": null,
  });

  renderView();

  expect(await screen.findByText("«плотность 80 г/м²»")).toBeVisible();
  expect(screen.getByText("проверьте сами")).toBeVisible();
});

it("предупреждает о документе, который истекает до вскрытия", async () => {
  navigation.params = new URLSearchParams("id=t1");
  routes({
    "/tenders/source": SOURCE,
    "/tenders/{tender_id}": {
      ...TENDER,
      checklist: [{ text: "Лицензия", done: true, document_id: "d1" }],
      documents: [
        {
          id: "d1",
          tender_id: null,
          title: "Лицензия на торговлю",
          file_name: "license.pdf",
          content_type: "application/pdf",
          size_bytes: 2048,
          valid_until: "2099-01-05",
          warning: "before_deadline",
          created_at: "2026-12-20T10:00:00Z",
        },
      ],
    },
    "/tenders/{tender_id}/products": [],
    "/tenders/profile": null,
  });

  renderView();

  expect(await screen.findByText(/Один документ истекает до вскрытия/)).toBeVisible();
  expect(screen.getByText("Истекает до вскрытия заявок")).toBeVisible();
  expect(screen.getByRole("button", { name: "Открепить документ от «Лицензия»" })).toBeVisible();
});

it("для проигранного лота записывает причину", async () => {
  navigation.params = new URLSearchParams("id=t1");
  routes({
    "/tenders/source": SOURCE,
    "/tenders/{tender_id}": { ...TENDER, stage: "lost" },
    "/tenders/{tender_id}/products": [],
    "/tenders/profile": null,
  });
  vi.mocked(api.PATCH).mockResolvedValue(ok({ ...TENDER, stage: "lost", loss_reason: "Цена" }));

  renderView();
  await userEvent.type(await screen.findByLabelText(/Причина/), "Цена");
  await userEvent.click(screen.getByRole("button", { name: "Сохранить итог" }));

  expect(api.PATCH).toHaveBeenCalledWith("/tenders/{tender_id}", {
    params: { path: { tender_id: "t1" } },
    body: { result_amount_kzt: null, loss_reason: "Цена" },
  });
});

it("на доске лот переводится на другой этап", async () => {
  navigation.params = new URLSearchParams("view=board");
  routes({
    "/tenders/source": SOURCE,
    "/tenders/board": [
      { stage: "new", total: 0, items: [] },
      { stage: "preparing", total: 1, items: [ROW] },
    ],
  });
  vi.mocked(api.PATCH).mockResolvedValue(ok(TENDER));

  renderView();
  const column = await screen.findByRole("region", { name: "Готовлю заявку" });
  await userEvent.selectOptions(
    within(column).getByLabelText("Этап лота «Бумага офисная А4»"),
    "submitted",
  );

  expect(api.PATCH).toHaveBeenCalledWith("/tenders/{tender_id}", {
    params: { path: { tender_id: "t1" } },
    body: { stage: "submitted" },
  });
  expect(screen.getByRole("link", { name: "Доска" })).toHaveAttribute("aria-current", "page");
});

it("реквизиты не уходят на сервер с неверным БИН", async () => {
  navigation.params = new URLSearchParams("view=profile");
  routes({ "/tenders/source": SOURCE, "/tenders/profile": null });
  vi.mocked(api.PUT).mockResolvedValue(
    ok({
      name: "ТОО Тест",
      bin: "971240001315",
      address: null,
      bank: null,
      iik: null,
      bik: null,
      director: null,
      phone: null,
      email: null,
      updated_at: "2026-12-22T10:00:00Z",
    }),
  );

  renderView();
  await userEvent.type(await screen.findByLabelText("Название компании"), "ТОО Тест");
  await userEvent.type(screen.getByLabelText("БИН или ИИН"), "971240001316");
  await userEvent.click(screen.getByRole("button", { name: "Сохранить реквизиты" }));
  expect(await screen.findByText(/БИН не проходит проверку/)).toBeVisible();
  expect(api.PUT).not.toHaveBeenCalled();

  const bin = screen.getByLabelText("БИН или ИИН");
  await userEvent.clear(bin);
  await userEvent.type(bin, "971240001315");
  await userEvent.click(screen.getByRole("button", { name: "Сохранить реквизиты" }));
  expect(api.PUT).toHaveBeenCalledWith("/tenders/profile", {
    body: expect.objectContaining({ name: "ТОО Тест", bin: "971240001315", bank: null }),
  });
});

it("менеджер видит реквизиты только для чтения", async () => {
  session.isOwner = false;
  navigation.params = new URLSearchParams("view=profile");
  routes({ "/tenders/source": SOURCE, "/tenders/profile": null });

  renderView();

  expect(await screen.findByText(/Реквизиты меняет владелец магазина/)).toBeVisible();
  expect(screen.getByLabelText("Название компании")).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Сохранить реквизиты" })).not.toBeInTheDocument();
});

it("итоги показывают долю побед и причины", async () => {
  navigation.params = new URLSearchParams("view=results");
  routes({
    "/tenders/source": SOURCE,
    "/tenders/summary": {
      days: 90,
      decided: 4,
      won: 1,
      lost: 3,
      win_rate: "25.0",
      won_amount_kzt: 450_000,
      submitted: 2,
      preparing: 1,
      reasons: [{ reason: "Цена выше, чем у победителя", count: 2 }],
    },
  });

  renderView();

  expect(await screen.findByText("25,0 %")).toBeVisible();
  expect(screen.getByText(/450\s000\s₸/)).toBeVisible();
  expect(screen.getByText("Цена выше, чем у победителя")).toBeVisible();
  expect(screen.getByRole("button", { name: "Скачать Excel" })).toBeVisible();
});

it("библиотека без документов подсказывает, что загрузить", async () => {
  navigation.params = new URLSearchParams("view=library");
  routes({ "/tenders/source": SOURCE, "/tenders/documents": [] });

  renderView();

  expect(await screen.findByText("Документов пока нет")).toBeVisible();
  expect(screen.getByRole("button", { name: "Загрузить в библиотеку" })).toBeDisabled();
});

it("сроки группируются по дню Алматы", () => {
  expect(monthRange({ year: 2027, month: 0 })).toEqual({
    from: "2026-12-31T19:00:00.000Z",
    to: "2027-01-31T19:00:00.000Z",
  });
  const groups = groupByDay([
    { ...ROW, id: "a", deadline_at: "2027-01-09T20:00:00Z" },
    { ...ROW, id: "b", deadline_at: "2027-01-10T05:00:00Z" },
    { ...ROW, id: "c", deadline_at: null },
  ]);
  expect(groups.map(([day, items]) => [day, items.map((item) => item.id)])).toEqual([
    ["2027-01-10", ["a", "b"]],
  ]);
});
