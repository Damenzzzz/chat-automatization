import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, type Schemas } from "@/lib/api/client";

import { checkedText, pendingText, SheetSync } from "./sheet-sync";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn() },
}));

const sheet: Schemas["SheetOut"] = {
  id: "s1",
  url: "https://docs.google.com/spreadsheets/d/abc/edit#gid=0",
  auto_sync: true,
  checked_at: "2027-01-01T10:00:00Z",
  updated_at: "2027-01-01T10:00:00Z",
  error: null,
  products: 10,
  hidden: 0,
  pending: 0,
  pending_names: [],
  skipped: 0,
  skipped_rows: [],
};

const ok = (data: unknown) => ({ data, response: new Response() }) as never;

function show(state: Partial<typeof sheet>, onChanged = vi.fn()) {
  vi.mocked(api.GET).mockResolvedValue(ok([{ ...sheet, ...state }]));
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <SheetSync onChanged={onChanged} />
    </SWRConfig>,
  );
  return onChanged;
}

describe("SheetSync", () => {
  beforeEach(() => vi.clearAllMocks());

  it("не показывается, пока магазин не загружал таблицу", async () => {
    vi.mocked(api.GET).mockResolvedValue(ok([]));
    const { container } = render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <SheetSync onChanged={vi.fn()} />
      </SWRConfig>,
    );
    await waitFor(() => expect(api.GET).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("выключает обновление по расписанию", async () => {
    show({});
    vi.mocked(api.PATCH).mockResolvedValue(ok({ ...sheet, auto_sync: false }));
    const toggle = await screen.findByRole("switch", { name: /Обновлять каталог/ });
    expect(toggle).toBeChecked();
    await userEvent.click(toggle);
    expect(api.PATCH).toHaveBeenCalledWith("/catalog/sheets/{sheet_id}", {
      params: { path: { sheet_id: "s1" } },
      body: { auto_sync: false },
    });
    expect(toggle).not.toBeChecked();
  });

  it("спрашивает о пропавших товарах и скрывает их по кнопке", async () => {
    const onChanged = show({ pending: 6, pending_names: ["Пионы", "Розы"] });
    vi.mocked(api.POST).mockResolvedValue(ok({ ...sheet, products: 4, hidden: 6 }));
    expect(await screen.findByText("Из таблицы пропало 6 товаров")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Скрыть от покупателей" }));
    expect(api.POST).toHaveBeenCalledWith("/catalog/sheets/{sheet_id}/missing", {
      params: { path: { sheet_id: "s1" } },
      body: { action: "hide" },
    });
    expect(screen.queryByText(/пропало/)).not.toBeInTheDocument();
    expect(screen.getByText(/Скрыто 6 товаров/)).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it("после «Обновить сейчас» ждёт проверку и обновляет список товаров", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onChanged = show({});
    vi.mocked(api.POST).mockResolvedValue(ok({ status: "queued" }));
    await user.click(await screen.findByRole("button", { name: "Обновить сейчас" }));
    expect(await screen.findByText(/Обновляем каталог из таблицы/)).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();

    vi.mocked(api.GET).mockResolvedValue(ok([{ ...sheet, checked_at: "2027-01-01T10:05:00Z" }]));
    await act(() => vi.advanceTimersByTimeAsync(2500));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(screen.queryByText(/Обновляем каталог из таблицы/)).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it("объясняет, почему таблица не читается", async () => {
    show({ error: "sheet_columns_changed" });
    expect(await screen.findByRole("alert")).toHaveTextContent(/переименовали или удалили колонку/);
  });
});

it("подписи карточки", () => {
  const now = new Date("2027-01-01T10:20:00Z").getTime();
  expect(checkedText(sheet, now)).toBe("Проверили 20 мин назад");
  expect(checkedText({ ...sheet, checked_at: null }, now)).toBe("Скоро проверим");
  expect(pendingText({ ...sheet, pending: 6, pending_names: ["Пионы", "Розы"] })).toBe(
    "«Пионы», «Розы» и ещё 4",
  );
});
