import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Notice } from "./notice";

describe("Notice", () => {
  it("использует роль status для info и success", () => {
    const { rerender } = render(<Notice>Информационное сообщение</Notice>);
    expect(screen.getByRole("status")).toHaveTextContent("Информационное сообщение");

    rerender(<Notice kind="success">Изменения сохранены</Notice>);
    expect(screen.getByRole("status")).toHaveTextContent("Изменения сохранены");
  });

  it("использует роль alert для ошибок", () => {
    render(<Notice kind="error">Не удалось сохранить настройки</Notice>);
    expect(screen.getByRole("alert")).toHaveTextContent("Не удалось сохранить настройки");
  });
});
