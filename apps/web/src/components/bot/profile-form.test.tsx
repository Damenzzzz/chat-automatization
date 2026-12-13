import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { ProfileForm } from "./profile-form";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    PUT: vi.fn(),
  },
}));

function renderForm() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <ProfileForm />
    </SWRConfig>,
  );
}

describe("ProfileForm", () => {
  const getMock = vi.mocked(api.GET);
  const putMock = vi.mocked(api.PUT);

  beforeEach(() => {
    getMock.mockReset();
    putMock.mockReset();
  });

  it("сохраняет сообщение об успехе и фокус на кнопке после сохранения новой версии", async () => {
    const user = userEvent.setup();
    const initial = {
      version: 1,
      tone: "Дружелюбный",
      greeting: "Здравствуйте!",
      rules: { address_form: "вы" },
      languages: ["ru", "kk"],
      model_policy: {},
      created_at: "2026-05-01T10:00:00Z",
    };

    getMock.mockResolvedValue({
      data: initial,
      response: new Response(null, { status: 200 }),
    } as never);
    putMock.mockResolvedValue({
      data: { ...initial, version: 2 },
      response: new Response(null, { status: 200 }),
    } as never);

    renderForm();

    const saveButton = await screen.findByRole("button", { name: "Сохранить" });
    saveButton.focus();
    await user.click(saveButton);

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Сохранено. Бот отвечает по новой версии.",
    );
    expect(screen.getByRole("button", { name: "Сохранить" })).toHaveFocus();
  });

  it("показывает ошибку загрузки профиля с кнопкой повтора", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValueOnce({
      error: { detail: "internal" },
      response: new Response(null, { status: 500 }),
    } as never);

    renderForm();
    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");

    getMock.mockResolvedValueOnce({
      error: { detail: "not_found" },
      response: new Response(null, { status: 404 }),
    } as never);

    await user.click(screen.getByRole("button", { name: "Попробовать снова" }));
    expect(await screen.findByLabelText("Как бот должен говорить")).toBeInTheDocument();
  });
});
