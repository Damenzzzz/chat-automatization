import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useContentScroll } from "./content-scroll";

let path = "/settings";
let entry = "a";

vi.mock("next/navigation", () => ({ usePathname: () => path }));

function Shell() {
  return (
    <div ref={useContentScroll()} data-testid="box">
      <main id="content" />
    </div>
  );
}

beforeEach(() => {
  path = "/settings";
  entry = "a";
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("navigation", {
    get currentEntry() {
      return { key: entry };
    },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useContentScroll", () => {
  it("помнит место и после открытия карточки по ссылке на той же странице", () => {
    const navigation = Object.assign(new EventTarget(), {
      currentEntry: { key: "a", url: "http://localhost/leads" },
    });
    vi.stubGlobal("navigation", navigation);
    path = "/leads";
    const { getByTestId, rerender } = render(<Shell />);
    const box = getByTestId("box");
    box.scrollTop = 700;
    fireEvent.scroll(box);

    const from = navigation.currentEntry;
    navigation.currentEntry = { key: "b", url: "http://localhost/leads?id=l1" };
    navigation.dispatchEvent(Object.assign(new Event("currententrychange"), { from }));

    path = "/dialogs";
    navigation.currentEntry = { key: "c", url: "http://localhost/dialogs" };
    rerender(<Shell />);
    expect(box.scrollTop).toBe(0);

    const back = { key: "b", url: "http://localhost/leads?id=l1" };
    navigation.currentEntry = back;
    navigation.dispatchEvent(Object.assign(new Event("currententrychange"), { from: { ...back } }));
    path = "/leads";
    rerender(<Shell />);
    expect(box.scrollTop).toBe(700);
  });

  it("новая страница открывается с начала, «Назад» возвращает на место", () => {
    const { getByTestId, rerender } = render(<Shell />);
    const box = getByTestId("box");
    box.scrollTop = 700;
    fireEvent.scroll(box);

    [path, entry] = ["/leads", "b"];
    rerender(<Shell />);
    expect(box.scrollTop).toBe(0);

    [path, entry] = ["/settings", "a"];
    rerender(<Shell />);
    expect(box.scrollTop).toBe(700);
  });

  it("без номера записи в истории опирается на сам переход назад", () => {
    vi.stubGlobal("navigation", undefined);
    const { getByTestId, rerender } = render(<Shell />);
    const box = getByTestId("box");
    box.scrollTop = 300;
    fireEvent.scroll(box);
    path = "/leads";
    rerender(<Shell />);
    path = "/settings";
    rerender(<Shell />);
    expect(box.scrollTop).toBe(0);
    box.scrollTop = 500;
    fireEvent.scroll(box);
    path = "/leads";
    rerender(<Shell />);
    fireEvent.popState(window);
    path = "/settings";
    rerender(<Shell />);
    expect(box.scrollTop).toBe(500);
  });

  it("листает содержимое с клавиатуры, но не из поля", () => {
    const { getByTestId } = render(<Shell />);
    const box = getByTestId("box");
    const scrollTo = vi.fn();
    Object.defineProperties(box, {
      clientHeight: { value: 800 },
      scrollHeight: { value: 2000 },
      scrollTo: { value: scrollTo },
    });
    fireEvent.keyDown(document.body, { key: "PageDown" });
    expect(scrollTo).toHaveBeenCalledWith({ top: 680, behavior: "smooth" });

    const field = document.body.appendChild(document.createElement("input"));
    field.focus();
    fireEvent.keyDown(field, { key: "PageDown" });
    expect(scrollTo).toHaveBeenCalledTimes(1);
    field.remove();
  });
});
