import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Stepper } from "./stepper";

describe("Stepper", () => {
  const steps = ["Магазин", "Каталог", "Каналы"];

  it("отмечает текущий шаг через aria-current и блокирует недостигнутые шаги", () => {
    render(<Stepper steps={steps} current={2} reached={2} onSelect={vi.fn()} />);

    expect(screen.getByRole("list", { name: "Шаги настройки" })).toBeInTheDocument();

    const step1 = screen.getByRole("button", { name: "Шаг 1: Магазин" });
    const step2 = screen.getByRole("button", { name: "Шаг 2: Каталог" });
    const step3 = screen.getByRole("button", { name: "Шаг 3: Каналы" });

    expect(step1).toBeEnabled();
    expect(step1).not.toHaveAttribute("aria-current");

    expect(step2).toBeEnabled();
    expect(step2).toHaveAttribute("aria-current", "step");

    expect(step3).toBeDisabled();
    expect(step3).not.toHaveAttribute("aria-current");
  });

  it("вызывает onSelect только для доступных шагов", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();

    render(<Stepper steps={steps} current={2} reached={2} onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: "Шаг 1: Магазин" }));
    await user.click(screen.getByRole("button", { name: "Шаг 3: Каналы" }));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(1);
  });
});
