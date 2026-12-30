import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { confirmLeave, FormFooter } from "./form-footer";

describe("FormFooter", () => {
  afterEach(() => vi.restoreAllMocks());

  it("показывает отмену только при правках и сохраняет по ⌘S", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());
    const onReset = vi.fn();
    const view = (dirty: boolean) => (
      <form onSubmit={onSubmit}>
        <input aria-label="Поле" />
        <FormFooter dirty={dirty} busy={false} saved onReset={onReset} />
      </form>
    );
    const { rerender } = render(view(false));
    expect(screen.queryByRole("button", { name: "Отменить правки" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Сохранено");

    rerender(view(true));
    expect(screen.getByRole("status")).toHaveTextContent("Есть несохранённые правки");
    await user.click(screen.getByLabelText("Поле"));
    fireEvent.keyDown(window, { code: "KeyS", metaKey: true });
    expect(onSubmit).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Отменить правки" }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("при правках спрашивает перед переходом по ссылке", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const onClick = vi.fn((event: React.MouseEvent) => event.preventDefault());
    const view = (dirty: boolean) => (
      <>
        <a href="/leads" onClick={onClick}>
          Заявки
        </a>
        <form>
          <FormFooter dirty={dirty} busy={false} />
        </form>
      </>
    );
    const { rerender } = render(view(true));
    await user.click(screen.getByRole("link"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();

    rerender(view(false));
    await user.click(screen.getByRole("link"));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("переспрашивает и при переходе не по ссылке", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const view = (dirty: boolean) => (
      <form>
        <FormFooter dirty={dirty} busy={false} />
      </form>
    );
    const { rerender, unmount } = render(view(true));
    expect(confirmLeave()).toBe(false);
    confirm.mockReturnValue(true);
    expect(confirmLeave()).toBe(true);

    confirm.mockClear();
    rerender(view(false));
    expect(confirmLeave()).toBe(true);
    rerender(view(true));
    unmount();
    expect(confirmLeave()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });
});
