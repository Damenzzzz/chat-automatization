import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { setAlerts } from "@/components/shell/attention";
import { api } from "@/lib/api/client";

import { SettingsView } from "./view";

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    POST: vi.fn(),
    PATCH: vi.fn(),
    DELETE: vi.fn(),
  },
}));

vi.mock("@/components/shell/session", () => ({
  useSession: () => ({
    me: { user_id: "owner-1", role: "owner", demo: false },
    shop: {
      id: "shop-1",
      name: "Цветы Пион",
      niche: "Цветы и подарки",
      city: "Алматы",
      links: { instagram: null, website: null, two_gis: null, kaspi: null },
      reply_templates: [{ title: "Оплата", text: "Kaspi" }],
      bot_paused: false,
      onboarding_step: 5,
      status: "active",
      demo: false,
    },
    isOwner: true,
  }),
}));

vi.mock("@/components/shell/attention", () => ({
  useAlertsEnabled: () => false,
  setAlerts: vi.fn(),
}));

vi.mock("@/lib/niches", () => ({
  useNiches: () => ({ niches: [], titles: ["Цветы и подарки"] }),
}));

describe("SettingsView", () => {
  const getMock = vi.mocked(api.GET);

  beforeEach(() => {
    getMock.mockReset();
  });

  it("связывает поля шаблонов с подписями, сбрасывает ошибку приглашения и управляет фокусом при удалении", async () => {
    const user = userEvent.setup();
    getMock.mockResolvedValue({
      data: [
        {
          id: "owner-1",
          role: "owner",
          name: "Исламбек",
          phone: "+77001112233",
          email: null,
          is_active: true,
        },
        {
          id: "mgr-1",
          role: "manager",
          name: "Алия",
          phone: "+77002223344",
          email: null,
          is_active: true,
        },
      ],
      response: new Response(null, { status: 200 }),
    } as never);

    render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <SettingsView />
      </SWRConfig>,
    );

    expect(screen.getByLabelText("Название кнопки")).toHaveValue("Оплата");
    expect(screen.getByLabelText("Текст ответа")).toHaveValue("Kaspi");

    const removeButton = await screen.findByRole("button", { name: "Убрать" });
    await user.click(removeButton);
    expect(screen.getByRole("button", { name: "Отмена" })).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Отмена" }));
    expect(screen.getByRole("button", { name: "Убрать" })).toHaveFocus();

    const inviteInput = screen.getByLabelText("Телефон или почта менеджера");
    await user.type(inviteInput, "bad");
    fireEvent.submit(inviteInput.closest("form")!);

    expect(inviteInput).toHaveAttribute("aria-invalid", "true");
    await user.type(inviteInput, "1");
    expect(inviteInput).not.toHaveAttribute("aria-invalid");
  });

  it("даёт оглавление групп и включает уведомления в браузере переключателем", async () => {
    getMock.mockResolvedValue({ data: [], response: new Response(null, { status: 200 }) } as never);
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <SettingsView />
      </SWRConfig>,
    );
    const contents = screen.getByRole("navigation", { name: "Разделы настроек" });
    expect(contents.querySelectorAll("a")).toHaveLength(4);
    expect(screen.getByRole("link", { name: "Команда" })).toHaveAttribute("href", "#team");

    const toggle = screen.getByRole("switch", { name: /Звук и уведомления в браузере/ });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await userEvent.click(toggle);
    await vi.waitFor(() => expect(setAlerts).toHaveBeenCalledWith(true));
  });
});
