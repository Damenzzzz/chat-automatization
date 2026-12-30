import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useSearchInput } from "./search-input";

function setup(value = "") {
  const commit = vi.fn();
  const hook = renderHook(({ q }) => useSearchInput(q, commit), { initialProps: { q: value } });
  return {
    commit,
    text: () => hook.result.current[0],
    type: (next: string) => act(() => hook.result.current[1](next)),
    address: (q: string) => hook.rerender({ q }),
    wait: () => act(() => vi.advanceTimersByTime(300)),
    unmount: hook.unmount,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useSearchInput", () => {
  it("отправляет набранное в адрес один раз после паузы", () => {
    const { commit, type, wait } = setup();
    type("пи");
    type("пион ");
    expect(commit).not.toHaveBeenCalled();
    wait();
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith("пион");
  });

  it("не трогает набранное дальше, когда адрес догнал прошлый запрос", () => {
    const { type, wait, address, text } = setup();
    type("пион ");
    wait();
    type("пион б");
    address("пион");
    expect(text()).toBe("пион б");
  });

  it("показывает новый запрос, когда адрес сменился не отсюда", () => {
    const { commit, type, wait, address, text } = setup();
    type("пион");
    wait();
    address("пион");
    address("");
    expect(text()).toBe("");
    address("роза");
    expect(text()).toBe("роза");
    wait();
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("после ухода со страницы никуда не ведёт", () => {
    const { commit, type, wait, unmount } = setup();
    type("пион");
    unmount();
    wait();
    expect(commit).not.toHaveBeenCalled();
  });
});
