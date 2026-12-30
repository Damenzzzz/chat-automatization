import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";
import { nav } from "@/test/navigation";

import { KnowledgeView } from "./view";

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), DELETE: vi.fn() },
}));
vi.mock("next/navigation", async () =>
  (await import("@/test/navigation")).navigationModule("/knowledge"),
);
vi.mock("@/components/shell/session", () => ({
  useSession: () => ({ me: { role: "owner", demo: false }, isOwner: true }),
}));

beforeEach(() => {
  nav.reset();
  vi.mocked(api.GET).mockImplementation((async (path: string) => ({
    data: path === "/kb" ? { total: 0, items: [] } : { total: 0, groups: [] },
    response: new Response(null, { status: 200 }),
  })) as never);
});

describe("KnowledgeView", () => {
  it("ссылка на новую статью срабатывает и во второй раз", async () => {
    const user = userEvent.setup();
    nav.reset("new=1");
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <KnowledgeView />
      </SWRConfig>,
    );
    const form = () => screen.queryByRole("region", { name: "Новая статья" });
    expect(form()).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Скрыть форму" }));
    expect(form()).toBeNull();
    expect(nav.search).toBe("");
    act(() => nav.set("new=1"));
    expect(form()).toBeInTheDocument();
  });
});
