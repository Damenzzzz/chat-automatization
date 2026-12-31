import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, apiFetch } from "@/lib/api/client";

import { Autotest, SandboxChat } from "./sandbox";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    POST: vi.fn(),
  },
  apiFetch: vi.fn(),
}));

describe("SandboxChat", () => {
  const postMock = vi.mocked(api.POST);

  beforeEach(() => {
    postMock.mockReset();
    Element.prototype.scrollTo = vi.fn();
  });

  it("показывает карточку товара с фото, которую получит покупатель", async () => {
    const user = userEvent.setup();
    postMock.mockResolvedValue({
      data: {
        reply: "Да, 101 роза есть.",
        trace: [],
        cards: [
          {
            id: "p-1",
            name: "101 красная роза",
            sku: null,
            price: 89000,
            stock: 3,
            image: "/products/p-1/photo?v=abc",
          },
        ],
      },
      response: new Response(),
    } as never);
    render(<SandboxChat stage />);
    await user.type(screen.getByLabelText("Сообщение боту"), "Нужна 101 роза{Enter}");
    expect(await screen.findByAltText("Фото: 101 красная роза")).toHaveAttribute(
      "src",
      "/api/products/p-1/photo?v=abc",
    );
    expect(screen.getByText(/89\s000/)).toBeVisible();
  });

  it("отправляет фото с вопросом и показывает его в переписке", async () => {
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => "blob:photo");
    vi.stubGlobal(
      "Request",
      class {
        constructor(
          public url: string,
          public init: RequestInit,
        ) {}
      },
    );
    vi.mocked(apiFetch).mockResolvedValue(
      new Response(JSON.stringify({ reply: "Похожий букет есть.", trace: [] })),
    );
    render(<SandboxChat />);

    const send = screen.getByRole("button", { name: "Отправить" });
    expect(send).toBeDisabled();
    await user.upload(
      screen.getByLabelText("Фото для бота"),
      new File(["jpeg"], "a.jpg", { type: "image/jpeg" }),
    );
    expect(screen.getByAltText("Выбранное фото")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Сообщение боту"), "Есть такой?");
    await user.click(send);

    expect(await screen.findByText("Похожий букет есть.")).toBeInTheDocument();
    expect(screen.getByAltText("Ваше фото")).toBeInTheDocument();
    expect(screen.queryByAltText("Выбранное фото")).toBeNull();
    const request = vi.mocked(apiFetch).mock.calls[0]![0] as unknown as {
      url: string;
      init: { body: FormData };
    };
    expect(request.url).toBe("/api/sandbox/photo");
    expect(request.init.body.get("message")).toBe("Есть такой?");
    expect(request.init.body.get("file")).toBeInstanceOf(File);
    expect(postMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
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
  const getMock = vi.mocked(api.GET);
  const postMock = vi.mocked(api.POST);
  const report = {
    total: 2,
    correct: 1,
    items: [
      { question: "Есть ли доставка?", answer: "Да", correct: true, reason: "Верно" },
      { question: "Какой график?", answer: "", correct: false, reason: "Не ответил" },
    ],
  };
  const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) }) as never;

  beforeEach(() => {
    getMock.mockReset();
    postMock.mockReset();
  });

  function show() {
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <Autotest count={2} />
      </SWRConfig>,
    );
  }

  it("показывает отчёт с доступным статусом каждого вопроса", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValue(ok(null));
    postMock.mockResolvedValue(ok(report));

    show();
    await user.click(screen.getByRole("button", { name: "Задать боту 2 вопросов" }));

    expect(await screen.findByText(/ответов верны/)).toBeInTheDocument();
    expect(screen.getByText(/Неверно:/)).toBeInTheDocument();
    expect(screen.getByText(/Верно:/)).toBeInTheDocument();
  });

  it("поднимает прошлый отчёт и учит бота ответу на его ошибку", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValue(ok({ ...report, checked_at: "2026-12-28T10:00:00Z" }));
    postMock.mockResolvedValue(ok({ id: "1" }));

    show();
    expect(await screen.findByText(/^Проверка 28 декабря/)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Как правильно ответить"), "С 9 до 21");
    await user.click(screen.getByRole("button", { name: "Научить бота", hidden: true }));

    expect(postMock).toHaveBeenCalledWith("/kb", {
      body: { title: "Какой график?", text: "С 9 до 21" },
    });
    expect(await screen.findByText(/Ответ в базе знаний/)).toBeInTheDocument();
  });
});
