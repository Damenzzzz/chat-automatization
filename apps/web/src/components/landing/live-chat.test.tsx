import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { LiveChat } from "./live-chat";

vi.mock("@/lib/api/client", () => ({
  api: {
    POST: vi.fn(),
  },
}));

describe("LiveChat", () => {
  const postMock = vi.mocked(api.POST);

  beforeEach(() => {
    postMock.mockReset();
    Element.prototype.scrollTo = vi.fn();
  });

  it("в режиме offline отвечает заготовленной репликой без обращения к API", async () => {
    const user = userEvent.setup();
    render(<LiveChat offline />);

    await user.click(screen.getByRole("button", { name: "Сколько стоит доставка?" }));
    expect(await screen.findByText(/По Алматы доставка стоит/)).toBeInTheDocument();
    expect(postMock).not.toHaveBeenCalled();
  });

  it("в обычном режиме подгружает API при отправке сообщения", async () => {
    const user = userEvent.setup();
    postMock.mockResolvedValueOnce({
      data: {
        reply: "Есть букет за 25 000 ₸.",
        cards: [],
      },
      response: new Response(null, { status: 200 }),
    } as never);

    render(<LiveChat />);

    await user.click(screen.getByRole("button", { name: "Сколько стоит доставка?" }));
    expect(await screen.findByText(/Есть букет за 25/)).toBeInTheDocument();
    expect(postMock).toHaveBeenCalledTimes(1);
  });
});
