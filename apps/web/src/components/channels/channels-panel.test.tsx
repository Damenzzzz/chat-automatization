import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { ChannelsPanel } from "./channels-panel";

vi.mock("@/components/shell/bot-state", () => ({
  useBotState: () => ({ data: undefined, mutate: vi.fn() }),
}));

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    POST: vi.fn(),
    PATCH: vi.fn(),
    DELETE: vi.fn(),
  },
}));

function renderChannels() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <ChannelsPanel />
    </SWRConfig>,
  );
}

describe("ChannelsPanel", () => {
  const getMock = vi.mocked(api.GET);
  const patchMock = vi.mocked(api.PATCH);
  const deleteMock = vi.mocked(api.DELETE);

  beforeEach(() => {
    getMock.mockReset();
    patchMock.mockReset();
    deleteMock.mockReset();
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
  });

  it("показывает ошибку загрузки каналов с кнопкой повтора и переносит длинные шаги WhatsApp", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValueOnce({
      error: { detail: "internal" },
      response: new Response(null, { status: 500 }),
    } as never);

    renderChannels();
    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");

    getMock.mockResolvedValueOnce({
      data: [],
      response: new Response(null, { status: 200 }),
    } as never);

    await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
    expect(await screen.findByLabelText("Токен бота")).toBeInTheDocument();
    expect(screen.getByText(/whatsapp_business_messaging/).closest("div")).toHaveClass(
      "min-w-0",
      "break-words",
    );
  });

  it("показывает статусы каналов и управляет паузой и переименованием с возвратом фокуса", async () => {
    const user = userEvent.setup();
    const telegram = {
      id: "ch-tg",
      type: "telegram",
      name: "@pion_bot",
      status: "active",
      paused: false,
      last_error: null,
      webhook_url: "https://api.test/webhooks/telegram/ch-tg",
    };
    const whatsapp = {
      id: "ch-wa",
      type: "whatsapp",
      name: "WhatsApp Пион",
      status: "error",
      paused: false,
      last_error: "Токен устарел",
      webhook_url: "https://api.test/webhooks/whatsapp/ch-wa",
      verify_token: "verify-1",
    };

    getMock.mockResolvedValueOnce({
      data: [telegram, whatsapp],
      response: new Response(null, { status: 200 }),
    } as never);

    renderChannels();

    expect(await screen.findByText("Работает, @pion_bot")).toBeInTheDocument();
    expect(screen.getByText("Ошибка подключения, WhatsApp Пион")).toBeInTheDocument();
    expect(screen.getByText("Токен устарел")).toBeInTheDocument();

    const tgSection = screen.getByRole("heading", { name: "Telegram" }).closest("section")!;
    patchMock.mockResolvedValueOnce({
      data: { ...telegram, paused: true },
      response: new Response(null, { status: 200 }),
    } as never);
    getMock.mockResolvedValueOnce({
      data: [{ ...telegram, paused: true }, whatsapp],
      response: new Response(null, { status: 200 }),
    } as never);

    await user.click(within(tgSection).getByRole("button", { name: "Приостановить" }));
    expect(patchMock).toHaveBeenCalledWith("/channels/{channel_id}", {
      params: { path: { channel_id: "ch-tg" } },
      body: { paused: true },
    });

    const pausedStatus = await within(tgSection).findByText("На паузе, @pion_bot");
    expect(pausedStatus).toHaveClass("bg-sun-soft");
    expect(within(tgSection).getByRole("button", { name: "Возобновить" })).toBeInTheDocument();

    // Отмена переименования возвращает фокус на кнопку «Переименовать»
    const renameButton = within(tgSection).getByRole("button", { name: "Переименовать" });
    await user.click(renameButton);
    const dialog = screen.getByRole("dialog", { name: "Переименовать канал" });
    expect(within(dialog).getByLabelText("Название канала")).toHaveValue("@pion_bot");
    await user.click(within(dialog).getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(renameButton).toHaveFocus();

    // Сохранение нового имени обновляет список и возвращает фокус на кнопку
    await user.click(renameButton);
    const renameDialog = screen.getByRole("dialog", { name: "Переименовать канал" });
    const input = within(renameDialog).getByLabelText("Название канала");
    await user.clear(input);
    await user.type(input, "Бот продаж");
    patchMock.mockResolvedValueOnce({
      data: { ...telegram, paused: true, name: "Бот продаж" },
      response: new Response(null, { status: 200 }),
    } as never);
    getMock.mockResolvedValueOnce({
      data: [{ ...telegram, paused: true, name: "Бот продаж" }, whatsapp],
      response: new Response(null, { status: 200 }),
    } as never);

    await user.click(within(renameDialog).getByRole("button", { name: "Сохранить" }));
    expect(patchMock).toHaveBeenLastCalledWith("/channels/{channel_id}", {
      params: { path: { channel_id: "ch-tg" } },
      body: { name: "Бот продаж" },
    });
    expect(await within(tgSection).findByText("На паузе, Бот продаж")).toBeInTheDocument();
    expect(renameButton).toHaveFocus();
  });

  it("подтверждает отключение через окно с последствиями и обновляет список", async () => {
    const user = userEvent.setup();
    const web = {
      id: "ch-web",
      type: "web",
      name: "pion.kz",
      status: "active",
      paused: false,
      last_error: null,
      public_key: "pub-1",
      domain: "pion.kz",
      snippet: '<script src="https://web.test/widget.js" data-key="pub-1"></script>',
    };

    getMock.mockResolvedValueOnce({
      data: [web],
      response: new Response(null, { status: 200 }),
    } as never);

    renderChannels();

    const webHeading = await screen.findByRole("heading", { name: "Сайт" });
    const webSection = webHeading.closest("section")!;
    const disconnectButton = within(webSection).getByRole("button", { name: "Отключить" });
    await user.click(disconnectButton);

    const modal = screen.getByRole("dialog", { name: "Отключить «pion.kz»" });
    expect(modal).toHaveTextContent("Бот перестанет отвечать в этом канале");
    expect(modal).toHaveTextContent("История диалогов и заявки останутся");
    expect(modal).toHaveTextContent("подключить снова в любой момент");

    await user.click(within(modal).getByRole("button", { name: "Отмена" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(disconnectButton).toHaveFocus();

    await user.click(disconnectButton);
    const confirmModal = screen.getByRole("dialog", { name: "Отключить «pion.kz»" });
    deleteMock.mockResolvedValueOnce({
      data: undefined,
      response: new Response(null, { status: 204 }),
    } as never);
    getMock.mockResolvedValueOnce({
      data: [],
      response: new Response(null, { status: 200 }),
    } as never);

    await user.click(within(confirmModal).getByRole("button", { name: "Отключить канал" }));
    expect(deleteMock).toHaveBeenCalledWith("/channels/{channel_id}", {
      params: { path: { channel_id: "ch-web" } },
    });
    expect(await within(webSection).findByText("Не подключён")).toBeInTheDocument();
  });
});
