import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { SetupWizard } from "./wizard";

const pushMock = vi.fn();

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
  useSearchParams: () => new URLSearchParams("step=2"),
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
      onboarding_step: 2,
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
});
