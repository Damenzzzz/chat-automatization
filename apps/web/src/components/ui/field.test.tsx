import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { SelectField, TextArea, TextField } from "./field";

describe("TextField", () => {
  it("связывает подпись с полем ввода и не ставит aria-invalid без ошибки", async () => {
    const user = userEvent.setup();

    render(<TextField label="Название магазина" placeholder="Цветы Пион" />);

    const input = screen.getByLabelText("Название магазина");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).not.toHaveAttribute("aria-describedby");

    await user.type(input, "Пион");
    expect(input).toHaveValue("Пион");
  });

  it("сохраняет связь label и ошибки при явном id", () => {
    render(<TextField id="custom-shop" label="Название" error="Введите название" />);

    const input = screen.getByLabelText("Название");
    expect(input).toHaveAttribute("id", "custom-shop");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("Введите название");
  });

  it("привязывает подсказку и ошибку к полю через aria-describedby и aria-invalid", () => {
    render(
      <TextField
        label="Заголовок"
        hint="До 200 символов"
        error="Поле обязательно для заполнения"
      />,
    );

    const input = screen.getByLabelText("Заголовок");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("До 200 символов Поле обязательно для заполнения");
  });
});

describe("TextArea", () => {
  it("привязывает подпись и текст ошибки к многострочному полю", () => {
    render(<TextArea id="custom-area" label="Текст статьи" error="Напишите текст статьи." />);

    const textarea = screen.getByLabelText("Текст статьи");
    expect(textarea).toHaveAttribute("id", "custom-area");
    expect(textarea).toHaveAttribute("aria-invalid", "true");
    expect(textarea).toHaveAccessibleDescription("Напишите текст статьи.");
  });
});

describe("SelectField", () => {
  it("связывает подпись, ошибку и позволяет выбрать значение", async () => {
    const user = userEvent.setup();

    render(
      <SelectField label="Категория" error="Выберите категорию">
        <option value="flowers">Цветы</option>
        <option value="coffee">Кофейня</option>
      </SelectField>,
    );

    const select = screen.getByLabelText("Категория");
    expect(select).toHaveAttribute("aria-invalid", "true");
    expect(select).toHaveAccessibleDescription("Выберите категорию");

    await user.selectOptions(select, "coffee");
    expect(select).toHaveValue("coffee");
  });
});
