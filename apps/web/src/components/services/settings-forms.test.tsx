import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { schedule, type Automation } from "./catalog";
import { SettingsForm } from "./settings-forms";

const settings = { day_before: true, hours_before: 2 };

describe("Напоминания о записи", () => {
  it("меняет оба срока", () => {
    const change = vi.fn();
    render(
      <SettingsForm kind="booking_reminders" value={settings} onChange={change} disabled={false} />,
    );
    fireEvent.click(screen.getByLabelText("Напомнить накануне"));
    expect(change).toHaveBeenLastCalledWith({ day_before: false, hours_before: 2 });
    fireEvent.change(screen.getByLabelText("Напомнить в день визита за"), {
      target: { value: "20" },
    });
    expect(change).toHaveBeenLastCalledWith({ day_before: true, hours_before: 12 });
  });

  it("показывает, когда напомнит", () => {
    const item = (value: typeof settings) =>
      ({ kind: "booking_reminders", settings: value }) as Automation;
    expect(schedule(item(settings))).toBe("накануне и за 2 ч до визита");
    expect(schedule(item({ day_before: false, hours_before: 0 }))).toBe("время не выбрано");
  });
});
