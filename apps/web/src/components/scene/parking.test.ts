import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { park, unpark } from "./parking";

const make = () => ({ current: { setPaused: vi.fn(), dispose: vi.fn() } });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

describe("стоянка сцены", () => {
  it("возврат на страницу застаёт ту же сцену", () => {
    const slot = make();
    const scene = slot.current;
    park(slot);
    expect(scene.setPaused).toHaveBeenCalledWith(true);
    expect(unpark(slot)).toBe(true);
    vi.runAllTimers();
    expect(scene.dispose).not.toHaveBeenCalled();
  });

  it("забытую сцену разбирает, и держит только одну", () => {
    const first = make();
    const second = make();
    const [a, b] = [first.current, second.current];
    park(first);
    park(second);
    expect(a.dispose).toHaveBeenCalledTimes(1);
    expect(first.current).toBeNull();
    vi.runAllTimers();
    expect(b.dispose).toHaveBeenCalledTimes(1);
    expect(unpark(second)).toBe(false);
  });
});
