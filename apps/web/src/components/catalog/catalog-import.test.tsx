import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { CatalogImport } from "./catalog-import";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    POST: vi.fn(),
  },
  apiFetch: vi.fn(),
}));

function renderImport() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <CatalogImport onDone={vi.fn()} />
    </SWRConfig>,
  );
}

describe("CatalogImport", () => {
  const getMock = vi.mocked(api.GET);
  const postMock = vi.mocked(api.POST);

  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
  });

  it("связывает ошибку дублирования колонки с select через aria-describedby и показывает кнопку повтора при сбое загрузки сопоставления", async () => {
    const user = userEvent.setup();
    postMock.mockResolvedValueOnce({
      data: { id: "job-1", file_name: "catalog.xlsx" },
      response: new Response(null, { status: 200 }),
    } as never);
    getMock.mockResolvedValueOnce({
      error: { detail: "internal" },
      response: new Response(null, { status: 500 }),
    } as never);

    renderImport();

    await user.type(
      screen.getByLabelText("Или ссылка на Google Таблицу"),
      "https://docs.google.com/spreadsheets/d/1",
    );
    await user.click(screen.getByRole("button", { name: "Загрузить таблицу" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");

    getMock.mockResolvedValueOnce({
      data: {
        method: "heuristic",
        columns: [
          { column: "Товар", field: "name", confidence: 0.9, samples: ["Роза"] },
          { column: "Цена", field: "price", confidence: 0.5, samples: ["5000"] },
        ],
      },
      response: new Response(null, { status: 200 }),
    } as never);

    await user.click(screen.getByRole("button", { name: "Попробовать снова" }));

    const priceSelect = await screen.findByLabelText("Что в колонке Цена");
    expect(priceSelect).toHaveAccessibleDescription("ИИ не уверен, проверьте");

    await user.selectOptions(priceSelect, "name");
    expect(priceSelect).toHaveAttribute("aria-invalid", "true");
    expect(priceSelect).toHaveAccessibleDescription("Выбрано для нескольких колонок");
    expect(screen.getByRole("button", { name: "Загрузить товары" })).toBeDisabled();
  });

  it("таблицу по ссылке предлагает обновлять дальше и передаёт выбор", async () => {
    const user = userEvent.setup();
    const ok = (data: unknown) =>
      ({ data, response: new Response(null, { status: 200 }) }) as never;
    postMock.mockResolvedValue(ok({ id: "job-1", file_name: "gsheet.csv" }));
    getMock.mockResolvedValue(
      ok({
        method: "heuristic",
        columns: [{ column: "Товар", field: "name", confidence: 0.9, samples: ["Роза"] }],
      }),
    );
    renderImport();
    await user.type(
      screen.getByLabelText("Или ссылка на Google Таблицу"),
      "https://docs.google.com/spreadsheets/d/1",
    );
    await user.click(screen.getByRole("button", { name: "Загрузить таблицу" }));
    const toggle = await screen.findByRole("switch", { name: /Дальше обновлять каталог/ });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await user.click(screen.getByRole("button", { name: "Загрузить товары" }));
    expect(postMock).toHaveBeenLastCalledWith("/catalog/uploads/{job_id}/confirm", {
      params: { path: { job_id: "job-1" } },
      body: { mapping: { Товар: "name" }, auto_sync: false },
    });
  });

  async function runImport(job: Record<string, unknown>) {
    const user = userEvent.setup();
    postMock.mockImplementation(((path: string) =>
      Promise.resolve({
        data: path.endsWith("/confirm")
          ? { id: "job-1", status: "queued" }
          : { id: "job-1", file_name: "catalog.xlsx" },
        response: new Response(null, { status: 200 }),
      })) as never);
    getMock.mockImplementation(((path: string) =>
      Promise.resolve({
        data: path.startsWith("/ingest-jobs")
          ? job
          : {
              method: "heuristic",
              columns: [{ column: "Товар", field: "name", confidence: 0.9, samples: ["Роза"] }],
            },
        response: new Response(null, { status: 200 }),
      })) as never);

    renderImport();
    await user.type(
      screen.getByLabelText("Или ссылка на Google Таблицу"),
      "https://docs.google.com/spreadsheets/d/1",
    );
    await user.click(screen.getByRole("button", { name: "Загрузить таблицу" }));
    await user.click(await screen.findByRole("button", { name: "Загрузить товары" }));
  }

  it("показывает пропущенные строки с листом и номером строки", async () => {
    await runImport({
      id: "job-1",
      status: "done",
      progress: 1,
      rows_total: 3,
      rows_done: 3,
      stats: { created: 1, updated: 0, unchanged: 0, skipped_empty: 0, errors: 2 },
      errors: [
        { row: 7, sheet: null, reason: "цена «от 5000» — не одна точная сумма" },
        { row: 3, sheet: "Склад 2", reason: "остаток «-2» меньше нуля" },
      ],
    });

    expect(await screen.findByText("2 строки пропущены.", { exact: false })).toBeVisible();
    const items = screen.getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Строка 7: цена «от 5000» — не одна точная сумма");
    expect(items[1]).toHaveTextContent("Лист «Склад 2», строка 3: остаток «-2» меньше нуля");
  });

  it("объясняет, почему файл не загрузился", async () => {
    await runImport({
      id: "job-1",
      status: "failed",
      progress: 0,
      rows_total: null,
      rows_done: 0,
      stats: { errors: 1 },
      errors: [{ row: null, sheet: null, reason: "файл защищён паролем — снимите пароль" }],
    });

    expect(await screen.findByText(/Файл не загрузился: файл защищён паролем/)).toBeVisible();
    expect(screen.queryByRole("listitem")).toBeNull();
    expect(screen.getByRole("button", { name: "Загрузить ещё файл" })).toBeVisible();
  });
});
