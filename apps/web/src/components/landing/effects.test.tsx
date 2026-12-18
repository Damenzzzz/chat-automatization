import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Reveal, RotatingWords, Starfield } from "./effects";

type ObserverEntry = { target: Element; isIntersecting: boolean };

function stubObservers() {
  const created: {
    observe: ReturnType<typeof vi.fn>;
    unobserve: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    trigger: (entries: ObserverEntry[]) => void;
  }[] = [];

  class MockIntersectionObserver {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
    constructor(private readonly callback: (entries: ObserverEntry[]) => void) {
      created.push({
        observe: this.observe,
        unobserve: this.unobserve,
        disconnect: this.disconnect,
        trigger: (entries) => this.callback(entries),
      });
    }
  }

  vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
  return created;
}

function stubMatchMedia(reduced: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: reduced,
      media: "(prefers-reduced-motion: reduce)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

describe("effects", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    stubMatchMedia(false);
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("делит один IntersectionObserver между всеми Reveal и раскрывает элемент при появлении", () => {
    const observers = stubObservers();

    const { container } = render(
      <>
        <Reveal>Первый</Reveal>
        <Reveal delay={100}>Второй</Reveal>
        <Reveal as="section">Третий</Reveal>
      </>,
    );

    expect(observers).toHaveLength(1);
    expect(observers[0].observe).toHaveBeenCalledTimes(3);

    const targets = container.querySelectorAll("[data-reveal]");
    act(() => {
      observers[0].trigger([{ target: targets[1], isIntersecting: true }]);
    });

    expect(targets[0]).toHaveAttribute("data-reveal", "");
    expect(targets[1]).toHaveAttribute("data-reveal", "shown");
    expect(observers[0].unobserve).toHaveBeenCalledWith(targets[1]);
  });

  it("останавливает цикл Starfield при скрытии вкладки и уходе с экрана", () => {
    const observers = stubObservers();
    const resizeCallbacks: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe = vi.fn();
        disconnect = vi.fn();
        constructor(cb: () => void) {
          resizeCallbacks.push(cb);
        }
      },
    );

    const ctx = {
      clearRect: vi.fn(),
      setTransform: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      stroke: vi.fn(),
      createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
      globalAlpha: 1,
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);

    let rafId = 0;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    const rafSpy = vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      const id = ++rafId;
      rafCallbacks.set(id, cb);
      return id;
    });
    void rafSpy;
    const cancelSpy = vi.fn((id: number) => {
      rafCallbacks.delete(id);
    });
    vi.stubGlobal("cancelAnimationFrame", cancelSpy);

    const { container } = render(<Starfield />);
    const canvas = container.querySelector("canvas")!;
    Object.defineProperty(canvas, "clientWidth", { configurable: true, value: 400 });
    Object.defineProperty(canvas, "clientHeight", { configurable: true, value: 200 });

    const widthSetter = vi.fn();
    Object.defineProperty(canvas, "width", {
      configurable: true,
      get: () => 400,
      set: widthSetter,
    });

    // Первый resize обновляет размер; повторный с теми же габаритами canvas не пересоздаёт
    act(() => {
      resizeCallbacks[0]();
    });
    expect(widthSetter).toHaveBeenCalledTimes(1);
    act(() => {
      resizeCallbacks[0]();
    });
    expect(widthSetter).toHaveBeenCalledTimes(1);

    // Идёт цикл анимации
    expect(rafCallbacks.size).toBe(1);

    // Вкладка скрыта — цикл остановлен
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(rafCallbacks.size).toBe(0);
    expect(cancelSpy).toHaveBeenCalled();

    // Вкладка снова видна — цикл возобновляется
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(rafCallbacks.size).toBe(1);

    // Canvas ушёл с экрана — цикл остановлен
    act(() => {
      observers[0].trigger([{ target: canvas, isIntersecting: false }]);
    });
    expect(rafCallbacks.size).toBe(0);

    // Canvas вернулся на экран — цикл возобновляется
    act(() => {
      observers[0].trigger([{ target: canvas, isIntersecting: true }]);
    });
    expect(rafCallbacks.size).toBe(1);
  });

  it("рисует Starfield один раз без цикла при prefers-reduced-motion", () => {
    stubMatchMedia(true);
    stubObservers();
    const ctx = {
      clearRect: vi.fn(),
      setTransform: vi.fn(),
      beginPath: vi.fn(),
      arc: vi.fn(),
      fill: vi.fn(),
      globalAlpha: 1,
      fillStyle: "",
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    const raf = vi.fn();
    vi.stubGlobal("requestAnimationFrame", raf);

    render(<Starfield />);
    expect(ctx.clearRect).toHaveBeenCalledTimes(1);
    expect(raf).not.toHaveBeenCalled();
  });

  it("останавливает смену слов в RotatingWords вне экрана и при скрытой вкладке", () => {
    const observers = stubObservers();
    const { container } = render(<RotatingWords words={["первое", "второе", "третье"]} />);
    const shown = () => container.querySelector("[aria-hidden]")?.textContent;
    expect(shown()).toBe("первое");

    act(() => {
      vi.advanceTimersByTime(2600);
    });
    expect(shown()).toBe("второе");

    // Ушёл с экрана — таймер остановлен
    act(() => {
      observers[0].trigger([
        { target: screen.getByText("первое, второе, третье"), isIntersecting: false },
      ]);
      vi.advanceTimersByTime(5200);
    });
    expect(shown()).toBe("второе");

    // Вернулся на экран — продолжает меняться
    act(() => {
      observers[0].trigger([
        { target: screen.getByText("первое, второе, третье"), isIntersecting: true },
      ]);
      vi.advanceTimersByTime(2600);
    });
    expect(shown()).toBe("третье");
  });
});
