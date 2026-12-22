import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Switch } from "./switch";

describe("Switch", () => {
  it("называется подписью и переключается", async () => {
    const onChange = vi.fn();
    render(<Switch checked={false} onChange={onChange} label="Утренняя сводка" hint="В 9:00" />);
    const toggle = screen.getByRole("switch", { name: /Утренняя сводка/ });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    await userEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});
