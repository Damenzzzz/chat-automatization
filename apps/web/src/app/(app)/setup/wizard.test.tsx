import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { SetupWizard } from "./wizard";

const { pushMock, searchParamsMock, onboardingStep } = vi.hoisted(() => ({
  pushMock: vi.fn(),
  searchParamsMock: { value: "step=2" },
  onboardingStep: { value: 2 },
}));

vi.mock("@/lib/api/client", () => ({
  api: {
    GET: vi.fn(),
    POST: vi.fn(),
    PATCH: vi.fn(),
  },
  apiFetch: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock }),
  useSearchParams: () => new URLSearchParams(searchParamsMock.value),
}));

vi.mock("@/components/shell/session", () => ({
  useSession: () => ({
    shop: {
      id: "shop-1",
      name: "Цветы Пион",
      niche: null,
      city: null,
      links: { instagram: null, website: null, two_gis: null, kaspi: null },
      reply_templates: [],
      bot_paused: false,
      onboarding_step: onboardingStep.value,
      status: "onboarding",
      demo: false,
    },
    isOwner: true,
  }),
}));

describe("SetupWizard", () => {
  const patchMock = vi.mocked(api.PATCH);

  beforeEach(() => {
    patchMock.mockReset();
    pushMock.mockReset();
    searchParamsMock.value = "step=2";
    onboardingStep.value = 2;
    Element.prototype.scrollTo = vi.fn();
  });

  it("показывает ошибку при сбое перехода на следующий шаг вместо падения", async () => {
    const user = userEvent.setup();
    patchMock.mockResolvedValueOnce({
      error: { detail: "demo_read_only" },
      response: new Response(null, { status: 403 }),
    } as never);

    render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <SetupWizard />
      </SWRConfig>,
    );

    await user.click(screen.getByRole("button", { name: "Пропустить пока" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("В демо-магазине это отключено.");
    expect(pushMock).not.toHaveBeenCalled();
  });

  it("подгружает песочницу и автопроверку на четвёртом шаге", async () => {
    searchParamsMock.value = "step=4";
    onboardingStep.value = 4;

    render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <SetupWizard />
      </SWRConfig>,
    );

    expect(await screen.findByRole("button", { name: "Новый диалог" })).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Задать боту 20 вопросов" }),
    ).toBeInTheDocument();
  });

  it("на первом шаге говорит, почему не перешли дальше", async () => {
    const user = userEvent.setup();
    searchParamsMock.value = "step=1";
    onboardingStep.value = 1;
    const answer = (status: number, body: object) =>
      ({ ...body, response: new Response(null, { status }) }) as never;
    vi.mocked(api.GET).mockResolvedValue(answer(200, { data: [] }));
    patchMock
      .mockResolvedValueOnce(
        answer(200, { data: { onboarding_step: 1, name: "Цветы Пион", links: {} } }),
      )
      .mockResolvedValueOnce(answer(500, { error: { detail: "internal" } }));
    render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <SetupWizard />
      </SWRConfig>,
    );
    await user.click(await screen.findByRole("button", { name: "Сохранить и продолжить" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Сервер не ответил.");
    expect(pushMock).not.toHaveBeenCalled();
  });

  it("с несохранёнными данными магазина не меняет шаг без вопроса", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    searchParamsMock.value = "step=1";
    vi.mocked(api.GET).mockResolvedValue({
      data: [],
      response: new Response(null, { status: 200 }),
    } as never);
    render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <SetupWizard />
      </SWRConfig>,
    );
    await user.type(screen.getByDisplayValue("Цветы Пион"), " и роза");
    await user.click(screen.getByRole("button", { name: /Товары|Каталог/ }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(pushMock).not.toHaveBeenCalled();
    confirm.mockRestore();
  });
});
