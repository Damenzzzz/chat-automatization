import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Button } from "./button";

describe("Button", () => {
  it("рендерит кнопку с type=button по умолчанию и вызывает onClick", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();

    render(<Button onClick={onClick}>Сохранить</Button>);

    const button = screen.getByRole("button", { name: "Сохранить" });
    expect(button).toHaveAttribute("type", "button");
    expect(button).toBeEnabled();

    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("блокирует кнопку и не вызывает onClick при disabled", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();

    render(
      <Button disabled onClick={onClick}>
        Отправить
      </Button>,
    );

    const button = screen.getByRole("button", { name: "Отправить" });
    expect(button).toBeDisabled();
    expect(button).not.toHaveAttribute("aria-busy");

    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("блокирует кнопку и выставляет aria-busy при loading", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();

    render(
      <Button type="submit" loading onClick={onClick}>
        Создаём
      </Button>,
    );

    const button = screen.getByRole("button", { name: "Создаём" });
    expect(button).toHaveAttribute("type", "submit");
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");

    await user.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
