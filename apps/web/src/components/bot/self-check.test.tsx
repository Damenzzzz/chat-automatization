import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { SelfCheck } from "./self-check";

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn(), PUT: vi.fn() } }));

const session = { isOwner: true };
vi.mock("@/components/shell/session", () => ({ useSession: () => session }));

const ok = (data: unknown) => ({ data, response: new Response(null, { status: 200 }) }) as never;

function show() {
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <SelfCheck />
    </SWRConfig>,
  );
}

describe("SelfCheck", () => {
  beforeEach(() => {
    session.isOwner = true;
    vi.mocked(api.GET)
      .mockReset()
      .mockResolvedValue(ok([{ kind: "self_check", enabled: false }]));
    vi.mocked(api.PUT).mockReset().mockResolvedValue(ok({}));
  });

  it("включает самопроверку одним нажатием", async () => {
    show();
    await userEvent.click(await screen.findByRole("switch", { name: /Проверять самому/ }));
    expect(api.PUT).toHaveBeenCalledWith("/automations/{kind}", {
      params: { path: { kind: "self_check" } },
      body: { enabled: true },
    });
  });

  it("менеджеру не показывается", () => {
    session.isOwner = false;
    show();
    expect(screen.queryByRole("switch")).not.toBeInTheDocument();
    expect(api.GET).not.toHaveBeenCalled();
  });
});
