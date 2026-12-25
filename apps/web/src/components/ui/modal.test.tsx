import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
