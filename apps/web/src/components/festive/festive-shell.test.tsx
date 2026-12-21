import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FestiveToggle } from "./festive-shell";

describe("FestiveToggle", () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useFakeTimers({ toFake: ["Date"] });
  });
  afterEach(() => vi.useRealTimers());

  it("в сезон включён сам и запоминает выключение", async () => {
    vi.setSystemTime(new Date(2026, 11, 22));
    const user = userEvent.setup();
    render(<FestiveToggle />);
    const toggle = screen.getByRole("switch", { name: "Новогодний режим" });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(window.localStorage.getItem("satushy:festive")).toBe("off");
  });

  it("вне сезона не показывается", () => {
    vi.setSystemTime(new Date(2027, 2, 1));
    act(() => void render(<FestiveToggle />));
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
