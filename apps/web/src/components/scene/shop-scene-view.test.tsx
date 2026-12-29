import { act, render } from "@testing-library/react";
import { Activity } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ShopScene } from "./shop-scene";
import { ShopSceneView } from "./shop-scene-view";

const { createShopScene } = vi.hoisted(() => ({ createShopScene: vi.fn() }));
vi.mock("./shop-scene", () => ({ createShopScene }));

let finish: () => void;

beforeEach(() => {
  vi.stubGlobal("WebGL2RenderingContext", class {});
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  createShopScene.mockImplementation(async (): Promise<ShopScene> => {
    const prepared = new Promise<void>((resolve) => (finish = resolve));
    return {
      prepare: () => prepared,
      setGuests: vi.fn(),
      setHour: vi.fn(),
      setDisplay: vi.fn(),
      setSeller: vi.fn(),
      setFraming: vi.fn(),
      setPaused: vi.fn(),
      select: vi.fn(),
      nudge: vi.fn(),
      dispose: vi.fn(),
    };
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function page(mode: "visible" | "hidden", onReady: () => void) {
  return (
    <Activity mode={mode}>
      <ShopSceneView label="Лавка" guests={[]} hour={12} display="flowers" onReady={onReady} />
    </Activity>
  );
}

it("показывает сцену, только когда она готова рисовать", async () => {
  const onReady = vi.fn();
  const { container } = render(page("visible", onReady));
  await vi.waitFor(() => expect(createShopScene).toHaveBeenCalledOnce());
  expect(container.querySelector("canvas")).toHaveClass("opacity-0");
  expect(onReady).not.toHaveBeenCalled();

  await act(async () => finish());
  expect(container.querySelector("canvas")).toHaveClass("opacity-100");
  expect(onReady).toHaveBeenCalledOnce();
});

it("не теряет сцену, если уйти и вернуться, пока она готовится", async () => {
  const onReady = vi.fn();
  const { container, rerender } = render(page("visible", onReady));
  await vi.waitFor(() => expect(createShopScene).toHaveBeenCalledOnce());
  rerender(page("hidden", onReady));
  rerender(page("visible", onReady));

  await act(async () => finish());
  expect(createShopScene).toHaveBeenCalledOnce();
  expect(container.querySelector("canvas")).toHaveClass("opacity-100");
});

it("отдаёт сцене данные, пришедшие за время сборки", async () => {
  let build!: (scene: ShopScene) => void;
  const setHour = vi.fn();
  const scene = await createShopScene();
  createShopScene.mockReturnValue(new Promise<ShopScene>((resolve) => (build = resolve)));
  createShopScene.mockClear();
  const view = (hour: number) => (
    <ShopSceneView label="Лавка" guests={[]} hour={hour} display="flowers" />
  );
  const { rerender } = render(view(9));
  await vi.waitFor(() => expect(createShopScene).toHaveBeenCalledOnce());
  rerender(view(15));
  await act(async () => build({ ...scene, setHour }));
  expect(setHour).toHaveBeenCalledWith(15);
});

it("без видеокарты показывает замену", async () => {
  createShopScene.mockRejectedValue(new Error("WebGL"));
  const { findByText } = render(
    <ShopSceneView label="Лавка" guests={[]} hour={9} display="flowers" fallback="Без 3D" />,
  );
  expect(await findByText("Без 3D")).toBeInTheDocument();
});
