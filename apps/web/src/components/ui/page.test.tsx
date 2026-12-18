import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/errors";

import { Empty, FormError, LoadError, Loading, Page, PageHeader } from "./page";

describe("Page", () => {
  it("сохраняет левый отступ при разной максимальной ширине страниц", () => {
    render(
      <>
        <Page>
          <PageHeader title="Сегодня" />
        </Page>
        <Page className="max-w-6xl">
          <PageHeader title="Бот и песочница" />
        </Page>
      </>,
    );

    const standard = screen
      .getByRole("heading", { name: "Сегодня" })
      .closest("header")?.parentElement;
    const wide = screen
      .getByRole("heading", { name: "Бот и песочница" })
      .closest("header")?.parentElement;

    expect(standard).toHaveClass("max-w-5xl");
    expect(wide).toHaveClass("max-w-6xl");
    for (const page of [standard, wide]) {
      expect(page).toHaveClass("px-4", "sm:px-8");
      expect(page).not.toHaveClass("mx-auto");
    }
  });
});

describe("Loading", () => {
  it("объявляет загрузку через роль status", () => {
    render(<Loading label="Загружаем заявки" />);
    expect(screen.getByRole("status")).toHaveTextContent("Загружаем заявки");
  });
});

describe("LoadError", () => {
  it("показывает текст ошибки с ролью alert и вызывает retry по кнопке", async () => {
    const user = userEvent.setup();
    const retry = vi.fn();

    render(<LoadError error={new ApiError(500, null, "Сервер не ответил.")} retry={retry} />);

    expect(screen.getByRole("alert")).toHaveTextContent("Сервер не ответил.");
    const button = screen.getByRole("button", { name: "Попробовать снова" });
    expect(button).toHaveClass("min-h-11");

    await user.click(button);
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe("FormError", () => {
  it("рендерит ошибку формы с ролью alert и скрывается без ошибки", () => {
    const { rerender } = render(<FormError error={null} />);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    rerender(<FormError error={new ApiError(400, "settings_invalid", "Проверьте поля.")} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Проверьте поля.");
  });
});

describe("Empty", () => {
  it("показывает заголовок, подсказку и действие", () => {
    render(
      <Empty title="Ничего не нашлось" action={<button type="button">Сбросить</button>}>
        Попробуйте изменить фильтры.
      </Empty>,
    );

    expect(screen.getByText("Ничего не нашлось")).toBeInTheDocument();
    expect(screen.getByText("Попробуйте изменить фильтры.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Сбросить" })).toBeInTheDocument();
  });
});
