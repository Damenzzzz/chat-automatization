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
});
