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
});
