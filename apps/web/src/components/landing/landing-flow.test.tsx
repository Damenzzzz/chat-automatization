import { act, cleanup, createEvent, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LandingFlow } from "./landing-flow";
import { Stage } from "./stage";

let calm = false;
let y = 0;
let now = 0;
let frames: FrameRequestCallback[] = [];
let tall = 800;

/** Проматывает анимацию: кадр за кадром по 16 мс. */
function play(ms: number) {
  for (const end = now + ms; now < end;) {
    now += 16;
    const queue = frames;
    frames = [];
    queue.forEach((callback) => callback(now));
  }
}

function wheel(deltaY: number) {
  const event = createEvent.wheel(window, { deltaY });
  Object.defineProperty(event, "timeStamp", { value: now });
  act(() => void fireEvent(window, event));
}

function show() {
  return render(
    <>
      <LandingFlow />
      <Stage first>
        <section id="one">
          <a href="#three">К форме</a>
        </section>
      </Stage>
      <Stage>
        <section id="two">
          <input aria-label="Имя" />
        </section>
      </Stage>
      <Stage>
        <section id="three" />
      </Stage>
    </>,
  );
}

beforeEach(() => {
  calm = false;
  y = 0;
  now = 1000;
  tall = 800;
  frames = [];
  vi.stubGlobal("innerHeight", 800);
  vi.stubGlobal("matchMedia", () => ({
    matches: calm,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal("cancelAnimationFrame", () => {});
  vi.stubGlobal("scrollTo", ({ top }: { top: number }) => {
    y = Math.round(top);
  });
  vi.spyOn(performance, "now").mockImplementation(() => now);
  Object.defineProperty(window, "scrollY", { configurable: true, get: () => y });
  Object.defineProperty(document.documentElement, "scrollHeight", {
    configurable: true,
    value: 2400,
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const stops = [...document.querySelectorAll("[data-stop]")];
    const index = stops.findIndex((stop) => stop.contains(this));
    return { top: Math.max(0, index) * tall - y } as DOMRect;
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("LandingFlow", () => {
  it("одно движение колеса ведёт к следующему разделу", () => {
    show();
    act(() => void fireEvent.wheel(window, { deltaY: 100 }));
    play(300);
    expect(y).toBeGreaterThan(0);
    expect(y).toBeLessThan(800);
    play(1200);
    expect(y).toBe(800);
  });

  it("второй жест посреди перехода ведёт ещё на раздел дальше", () => {
    show();
    wheel(100);
    play(500);
    wheel(100);
    play(1200);
    expect(y).toBe(1600);
  });

  it("разворот посреди перехода сразу возвращает назад", () => {
    show();
    wheel(100);
    play(250);
    wheel(-100);
    play(1200);
    expect(y).toBe(0);
  });

  it("после смены размера окна остаётся на том же разделе", () => {
    show();
    wheel(100);
    play(1200);
    tall = 600;
    vi.stubGlobal("innerHeight", 600);
    act(() => void fireEvent(window, new Event("resize")));
    play(100);
    expect(y).toBe(600);
  });

  it("клавиша листает разделы, а в поле остаётся у поля", () => {
    const { getByLabelText } = show();
    fireEvent.keyDown(document.body, { key: "PageDown" });
    play(1400);
    expect(y).toBe(800);
    fireEvent.keyDown(getByLabelText("Имя"), { key: "ArrowDown" });
    play(1400);
    expect(y).toBe(800);
  });

  it("страница вниз не перескакивает конец высокого раздела", () => {
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 2900,
    });
    show();
    y = 1600;
    fireEvent.keyDown(document.body, { key: "PageDown" });
    play(1400);
    expect(y).toBe(2100);
  });

  it("ссылка приводит к разделу и переносит на него фокус", () => {
    const { getByText } = show();
    fireEvent.click(getByText("К форме"));
    play(2200);
    expect(y).toBe(1600);
    expect(document.activeElement?.id).toBe("three");
  });

  it("при уменьшении движения не вмешивается в прокрутку", () => {
    calm = true;
    show();
    expect(document.documentElement.dataset.flow).toBeUndefined();
    expect(fireEvent.wheel(window, { deltaY: 100 })).toBe(true);
  });
});
