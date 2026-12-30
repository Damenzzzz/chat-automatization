import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Modal } from "./modal";

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});

afterEach(() => vi.restoreAllMocks());

describe("Modal", () => {
  it("открывается с заголовком и закрывается кнопкой", async () => {
    const onClose = vi.fn();
    render(
      <Modal title="Отключить канал" onClose={onClose}>
        <p>Текст</p>
      </Modal>,
    );
    expect(screen.getByRole("dialog", { name: "Отключить канал" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Закрыть" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("закрывается, когда страницу с окном спрятали переходом", () => {
    const onClose = vi.fn();
    const page = (mode: "visible" | "hidden") => (
      <Activity mode={mode}>
        <Modal title="Новый товар" onClose={onClose}>
          <p>Текст</p>
        </Modal>
      </Activity>
    );
    const { container, rerender } = render(page("visible"));
    expect(container.querySelector("dialog")?.open).toBe(true);
    rerender(page("hidden"));
    expect(container.querySelector("dialog")?.open).toBe(false);
  });

  it("закрывается нажатием мимо окна, но не во время работы", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <Modal title="Окно" onClose={onClose} busy>
        <p>Текст</p>
      </Modal>,
    );
    const dialog = screen.getByRole("dialog", { name: "Окно" });
    fireEvent.click(dialog);
    expect(onClose).not.toHaveBeenCalled();

    rerender(
      <Modal title="Окно" onClose={onClose}>
        <p>Текст</p>
      </Modal>,
    );
    fireEvent.click(screen.getByText("Текст"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(dialog);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("Modal с формой", () => {
  const BOX = { left: 100, right: 500, top: 100, bottom: 400 } as DOMRect;

  function open(onSubmit = (event: React.FormEvent) => event.preventDefault()) {
    const onClose = vi.fn();
    render(
      <Modal title="Новый товар" onClose={onClose}>
        <form onSubmit={onSubmit}>
          <input aria-label="Название" />
          <button>Сохранить</button>
        </form>
      </Modal>,
    );
    const dialog = screen.getByRole("dialog", { name: "Новый товар" });
    vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(BOX);
    return { dialog, onClose };
  }

  it("не закрывается нажатием на отступ окна", () => {
    const { dialog, onClose } = open();
    fireEvent.click(dialog, { clientX: 110, clientY: 110 });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(dialog, { clientX: 20, clientY: 20 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("не закрывается, когда выделение текста закончили снаружи", () => {
    const { dialog, onClose } = open();
    fireEvent.pointerDown(screen.getByLabelText("Название"), { clientX: 200, clientY: 200 });
    fireEvent.click(dialog, { clientX: 20, clientY: 20 });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("с введённым текстом переспрашивает на Esc, крестике и мимо окна", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { dialog, onClose } = open();
    await user.type(screen.getByLabelText("Название"), "Пион");

    const cancel = new Event("cancel", { cancelable: true });
    fireEvent(dialog, cancel);
    expect(cancel.defaultPrevented).toBe(true);
    await user.click(screen.getByRole("button", { name: "Закрыть" }));
    fireEvent.click(dialog, { clientX: 20, clientY: 20 });
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(onClose).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    await user.click(screen.getByRole("button", { name: "Закрыть" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["стёрли", "П{Backspace}"],
    ["отправили", "Пион{Enter}"],
  ])("не переспрашивает, если введённое %s", async (_, keys) => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { onClose } = open();
    await user.type(screen.getByLabelText("Название"), keys);
    await user.click(screen.getByRole("button", { name: "Закрыть" }));
    expect(confirm).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
