import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CopyButton, CopyRow } from "./copy";

function mockClipboard(writeText: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
}

describe("CopyButton", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("копирует значение в буфер обмена и сбрасывает статус через 2 секунды", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    mockClipboard(writeText);

    render(<CopyButton value="https://satushy.kz/hook" />);

    const button = screen.getByRole("button", { name: "Копировать" });
    await act(async () => {
      fireEvent.click(button);
    });

    expect(writeText).toHaveBeenCalledWith("https://satushy.kz/hook");
    expect(button).toHaveTextContent("Скопировано");

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(button).toHaveTextContent("Копировать");
  });

  it("показывает подсказку при ошибке доступа к буферу обмена", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    mockClipboard(writeText);

    render(<CopyButton value="secret-token" label="Скопировать токен" />);

    const button = screen.getByRole("button", { name: "Скопировать токен" });
    await act(async () => {
      fireEvent.click(button);
    });

    expect(button).toHaveTextContent("Выделите и скопируйте вручную");

    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(button).toHaveTextContent("Скопировать токен");
  });
});

describe("CopyRow", () => {
  it("отображает подпись, значение и копирует его по кнопке", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    mockClipboard(writeText);

    render(<CopyRow label="Ключ виджета" value="pub_12345" secret />);

    expect(screen.getByText("Ключ виджета")).toBeInTheDocument();
    expect(screen.getByText("pub_12345")).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Копировать" }));
    });
    expect(writeText).toHaveBeenCalledWith("pub_12345");
  });
});
