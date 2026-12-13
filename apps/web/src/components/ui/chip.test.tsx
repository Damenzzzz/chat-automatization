import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Chip } from "./chip";

describe("Chip", () => {
  it("рендерит текст без кнопки удаления, если onRemove не передан", () => {
    render(<Chip>Вручную</Chip>);

    expect(screen.getByText("Вручную")).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("рендерит кнопку удаления с доступной подписью и вызывает onRemove", async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();

    render(
      <Chip onRemove={onRemove} removeLabel="Убрать тег Цветы">
        Цветы
      </Chip>,
    );

    await user.click(screen.getByRole("button", { name: "Убрать тег Цветы" }));
    expect(onRemove).toHaveBeenCalledTimes(1);
  });

  it("использует подпись по умолчанию для кнопки удаления", () => {
    render(<Chip onRemove={vi.fn()}>Тег</Chip>);

    expect(screen.getByRole("button", { name: "Убрать" })).toBeInTheDocument();
  });
});
