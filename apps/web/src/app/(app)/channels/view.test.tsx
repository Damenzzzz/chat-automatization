import { render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { ChannelsView } from "./view";

const session = vi.hoisted(() => ({ isOwner: true, me: { demo: false } }));

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn() } }));
vi.mock("@/components/shell/session", () => ({ useSession: () => session }));

function renderChannels() {
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <ChannelsView />
    </SWRConfig>,
  );
}

describe("ChannelsView", () => {
  beforeEach(() => {
    session.isOwner = true;
    vi.mocked(api.GET).mockReset();
    vi.mocked(api.GET).mockResolvedValue({
      data: [],
      response: new Response(null, { status: 200 }),
    } as never);
  });

  it("менеджеру говорит, кто подключает каналы, и не просит закрытые данные", () => {
    session.isOwner = false;
    renderChannels();
    expect(screen.getByText("Каналы подключает владелец магазина")).toBeInTheDocument();
    expect(api.GET).not.toHaveBeenCalled();
  });

  it("владельцу показывает каналы", async () => {
    renderChannels();
    expect((await screen.findAllByRole("button", { name: /Подключить/ })).length).toBeGreaterThan(
      0,
    );
  });
});
