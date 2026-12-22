import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { CustomerNoteField, CustomerOptOutField, CustomerTagsField } from "./customer-fields";

describe("CustomerTagsField", () => {
  it("добавляет и удаляет метки покупателя", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async (next: string[]) => next);

    render(<CustomerTagsField customerId="c-1" initialTags={["Опт"]} onSave={onSave} />);

    expect(screen.getByText("Опт")).toBeInTheDocument();
    const input = screen.getByLabelText("Метки покупателя");
    await user.type(input, "Постоянный{Enter}");

    expect(onSave).toHaveBeenCalledWith(["Опт", "Постоянный"]);
    expect(await screen.findByText("Постоянный")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Убрать метку «Опт»" }));
    expect(onSave).toHaveBeenCalledWith(["Постоянный"]);
    expect(screen.queryByText("Опт")).not.toBeInTheDocument();
  });
});

describe("CustomerNoteField", () => {
  it("сохраняет заметку при потере фокуса", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async () => {});

    render(<CustomerNoteField customerId="c-1" initialNote="" onSave={onSave} />);

    const area = screen.getByLabelText("Заметка для команды");
    await user.type(area, "Звонить до 18:00");
    await user.tab();

    expect(onSave).toHaveBeenCalledWith("Звонить до 18:00");
    expect(await screen.findByRole("status")).toHaveTextContent("Сохранено");
  });
});

describe("CustomerOptOutField", () => {
  it("показывает статус отказа и переключает его", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn(async () => {});

    const { rerender } = render(
      <CustomerOptOutField
        customerId="c-1"
        optedOut={false}
        optedOutAt={null}
        onToggle={onToggle}
      />,
    );

    expect(screen.getByText("Может получать рассылки")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Запретить рассылки" }));
    expect(onToggle).toHaveBeenCalledWith(true);

    rerender(
      <CustomerOptOutField
        customerId="c-1"
        optedOut={true}
        optedOutAt="2026-12-20T10:00:00Z"
        onToggle={onToggle}
      />,
    );
    expect(screen.getByText(/Отказался от рассылок/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Разрешить рассылки" }));
    expect(onToggle).toHaveBeenCalledWith(false);
  });
});
