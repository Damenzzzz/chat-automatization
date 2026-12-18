import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Bead, Sector } from "./dome-model";
import type { DomeOptions } from "./dome-scene";
import { ShopDome } from "./shop-dome";

const scene = {
  setBeads: vi.fn(),
  select: vi.fn(),
  nudge: vi.fn(),
  dispose: vi.fn(),
};
let options: DomeOptions | undefined;

vi.mock("./dome-scene", () => ({
  createDomeScene: (_canvas: HTMLCanvasElement, given: DomeOptions) => {
    options = given;
    return scene;
  },
}));

const beads: Bead[] = [
  {
    id: "c1",
    sector: 2,
    pole: 30,
    height: 0.3,
    tone: "waiting",
    name: "Нурлан",
    note: "Kaspi Red арқылы бөліп төлеуге бола ма?",
    channel: "Telegram",
    status: "ждёт вас 1 ч",
  },
];

const sectors: Sector[] = [
  { key: "whatsapp", label: "WhatsApp", count: 4, waiting: 0 },
  { key: "instagram", label: "Instagram", count: 0, waiting: 0 },
  { key: "telegram", label: "Telegram", count: 1, waiting: 1 },
  { key: "web", label: "Сайт", count: 0, waiting: 0 },
];

function renderDome() {
  return render(
    <ShopDome
      beads={beads}
      sectors={sectors}
      label="Шаңырақ магазина"
      hrefOf={(bead) => `/dialogs?id=${bead.id}`}
    />,
  );
}

describe("ShopDome", () => {
  beforeEach(() => {
    options = undefined;
    for (const mock of Object.values(scene)) mock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("без WebGL показывает каналы списком и не создаёт сцену", () => {
    renderDome();

    const list = screen.getByRole("list", { name: "Шаңырақ магазина" });
    expect(list).toHaveTextContent("WhatsApp 4");
    expect(list).toHaveTextContent("Telegram 1");
    expect(options).toBeUndefined();
  });

  describe("с WebGL", () => {
    beforeEach(() => {
      vi.stubGlobal("WebGL2RenderingContext", class {});
    });

    it("передаёт точки в сцену и открывает карточку выбранного покупателя", async () => {
      const user = userEvent.setup();
      const view = renderDome();
      await waitFor(() => expect(scene.setBeads).toHaveBeenCalledWith(beads));

      act(() => options?.onSelect("c1"));

      expect(screen.getByText("Нурлан")).toBeInTheDocument();
      expect(screen.getByText("Telegram, ждёт вас 1 ч")).toBeInTheDocument();
      expect(screen.getByRole("link", { name: "Открыть диалог" })).toHaveAttribute(
        "href",
        "/dialogs?id=c1",
      );
      expect(scene.select).toHaveBeenLastCalledWith("c1");

      await user.click(screen.getByRole("button", { name: "Закрыть карточку" }));
      expect(screen.queryByRole("link", { name: "Открыть диалог" })).not.toBeInTheDocument();
      expect(scene.select).toHaveBeenLastCalledWith(null);

      view.unmount();
      expect(scene.dispose).toHaveBeenCalledOnce();
    });

    it("поворачивается стрелками и закрывает карточку по Escape", async () => {
      const user = userEvent.setup();
      renderDome();
      await waitFor(() => expect(scene.setBeads).toHaveBeenCalled());

      screen.getByRole("group", { name: "Шаңырақ магазина" }).focus();
      await user.keyboard("{ArrowRight}{ArrowUp}");
      expect(scene.nudge).toHaveBeenNthCalledWith(1, 0.2, 0);
      expect(scene.nudge).toHaveBeenNthCalledWith(2, 0, 0.2);

      act(() => options?.onSelect("c1"));
      screen.getByRole("group", { name: "Шаңырақ магазина" }).focus();
      await user.keyboard("{Escape}");
      expect(screen.queryByText("Нурлан")).not.toBeInTheDocument();
    });

    it("показывает подсказку при наведении на точку", async () => {
      renderDome();
      await waitFor(() => expect(scene.setBeads).toHaveBeenCalled());

      act(() => options?.onHover("c1", 40, 60));
      expect(screen.getByText("Нурлан")).toBeInTheDocument();

      act(() => options?.onHover(null, 0, 0));
      expect(screen.queryByText("Нурлан")).not.toBeInTheDocument();
    });
  });
});
