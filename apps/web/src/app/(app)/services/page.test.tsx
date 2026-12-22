import { render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import ServicesPage, { metadata } from "./page";

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/services",
}));
vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn() } }));

it("использует новое название страницы в заголовке, вкладке и пустом состоянии", async () => {
  vi.mocked(api.GET).mockResolvedValue({
    data: [],
    response: new Response(null, { status: 200 }),
  } as never);

  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ServicesPage />
    </SWRConfig>,
  );

  expect(metadata.title).toBe("Автоматизации");
  expect(screen.getByRole("heading", { level: 1, name: "Автоматизации" })).toBeInTheDocument();
  expect(await screen.findByText("Автоматизаций пока нет")).toBeInTheDocument();
});
