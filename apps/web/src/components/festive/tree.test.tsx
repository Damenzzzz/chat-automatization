import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { LeadTree } from "./tree";
import { SLOTS, toySize } from "./tree-model";

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn() } }));

const lead = {
  id: "lead-1",
  conversation_id: "conv-1",
  contact_name: "Мадина",
  total_kzt: 45000,
};

function renderTree(items: unknown[], counts: Record<string, number>) {
  vi.mocked(api.GET).mockResolvedValue({
    data: { items, counts, next_before: null },
    response: new Response(null, { status: 200 }),
  } as never);
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <LeadTree />
    </SWRConfig>,
  );
}

describe("LeadTree", () => {
  beforeEach(() => vi.mocked(api.GET).mockReset());

  it("вешает игрушку за выполненную заявку и ведёт в диалог", async () => {
    const user = userEvent.setup();
    renderTree([lead], { done: 1, new: 2 });

    const toy = await screen.findByRole("link", {
      name: /Выполненная заявка: Мадина, 45\s000\s₸/,
    });
    expect(toy).toHaveAttribute("href", "/dialogs?id=conv-1");
    expect(screen.getByRole("heading")).toHaveTextContent("На ёлке 1 выполненная заявка");
    expect(screen.getByRole("link", { name: "2 новые заявки" })).toHaveAttribute(
      "href",
      "/leads?status=new",
    );
    await user.hover(toy);
    expect(screen.getByText("Мадина")).toBeInTheDocument();
  });

  it("без заявок подсказывает, как появится первая игрушка", async () => {
    renderTree([], { done: 0, new: 0 });
    expect(await screen.findByText(/Отметьте первую заявку выполненной/)).toBeInTheDocument();
    expect(screen.getByText(/звезда горит/)).toBeInTheDocument();
  });

  it("раскладывает места внутри ёлки и растит игрушку с суммой", () => {
    expect(new Set(SLOTS.map(({ x, y }) => `${x}:${y}`)).size).toBe(SLOTS.length);
    expect(SLOTS.every(({ x, y }) => x > 8 && x < 92 && y > 15 && y < 90)).toBe(true);
    expect(toySize(null, 100)).toBe(18);
    expect(toySize(100, 100)).toBe(30);
    expect(toySize(25, 100)).toBe(24);
  });
});
