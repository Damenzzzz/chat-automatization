import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { Autotest, SandboxChat } from "./sandbox";

vi.mock("@/lib/api/client", () => ({
  api: {
    POST: vi.fn(),
  },
}));

describe("SandboxChat", () => {
  const postMock = vi.mocked(api.POST);

  beforeEach(() => {
    postMock.mockReset();
    Element.prototype.scrollTo = vi.fn();
  });

  it("сохраняет фокус на поле ввода после отправки сообщения и поддерживает размер цели >= 44px", async () => {
    const user = userEvent.setup();
    postMock.mockResolvedValue({
      data: { reply: "Есть пионы от 15 000 ₸." },
      response: new Response(null, { status: 200 }),
    } as never);

    render(<SandboxChat />);

    const input = screen.getByLabelText("Сообщение боту");
    expect(input).toHaveClass("text-base");
    expect(screen.getByRole("button", { name: "Новый диалог" })).toHaveClass("min-h-11");

    await user.type(input, "Есть пионы?");
    await user.click(screen.getByRole("button", { name: "Отправить" }));

    expect(await screen.findByText("Есть пионы от 15 000 ₸.")).toBeInTheDocument();
    expect(input).toHaveFocus();
  });

  it("предлагает вопросы сферы магазина и показывает, как бот нашёл ответ", async () => {
    const user = userEvent.setup();
    postMock.mockResolvedValue({
      data: {
        reply: "Колодки есть.",
        trace: [{ node: "understand", intent: "product", lang: "ru" }],
      },
      response: new Response(null, { status: 200 }),
    } as never);

    render(<SandboxChat stage niche="auto_parts" />);
    await user.click(screen.getByRole("button", { name: "Есть колодки на Camry 70?" }));

    expect(await screen.findByText("Колодки есть.")).toBeInTheDocument();
    expect(postMock).toHaveBeenCalledWith("/sandbox/chat", {
      body: expect.objectContaining({ message: "Есть колодки на Camry 70?" }),
    });
    expect(screen.getByRole("button", { name: /Как бот нашёл ответ/ })).toBeInTheDocument();
  });
});

describe("Autotest", () => {
  const postMock = vi.mocked(api.POST);

  beforeEach(() => {
    postMock.mockReset();
  });

  it("показывает отчёт с доступным статусом каждого вопроса", async () => {
    const user = userEvent.setup();
    postMock.mockResolvedValue({
      data: {
        total: 2,
        correct: 1,
        items: [
          { question: "Есть ли доставка?", answer: "Да", correct: true, reason: "Верно" },
          { question: "Какой график?", answer: "", correct: false, reason: "Не ответил" },
        ],
      },
      response: new Response(null, { status: 200 }),
    } as never);

    render(<Autotest count={2} />);
    await user.click(screen.getByRole("button", { name: "Задать боту 2 вопросов" }));

    expect(await screen.findByText(/ответов верны/)).toBeInTheDocument();
    expect(screen.getByText(/Неверно:/)).toBeInTheDocument();
    expect(screen.getByText(/Верно:/)).toBeInTheDocument();
  });
});
