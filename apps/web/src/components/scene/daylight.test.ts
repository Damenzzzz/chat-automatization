import { describe, expect, it } from "vitest";

import { css, daylightAt, isDark, wrapHour } from "./daylight";

describe("daylightAt", () => {
  it("днём светло и лампа почти не нужна, ночью звёзды и лампа", () => {
    const noon = daylightAt(13);
    const night = daylightAt(23);
    expect(noon.stars).toBe(0);
    expect(noon.sun).toBeGreaterThan(0.95);
    expect(night.stars).toBe(1);
    expect(night.lamp).toBe(1);
    expect(night.keyPower).toBeLessThan(noon.keyPower);
  });

  it("меняется плавно в течение всех суток, включая полночь", () => {
    for (let hour = 0; hour < 24; hour += 0.1) {
      const now = daylightAt(hour);
      const next = daylightAt(hour + 0.1);
      expect(Math.abs(now.keyPower - next.keyPower)).toBeLessThan(0.4);
      expect(Math.abs(now.stars - next.stars)).toBeLessThan(0.2);
    }
  });

  it("принимает час за пределами суток", () => {
    expect(wrapHour(-1)).toBe(23);
    expect(daylightAt(26)).toEqual(daylightAt(2));
  });

  it("отличает ночь от дня", () => {
    expect(isDark(9)).toBe(false);
    expect(isDark(18)).toBe(false);
    expect(isDark(22.5)).toBe(true);
    expect(isDark(3)).toBe(true);
  });

  it("отдаёт цвет для CSS", () => {
    expect(css([1, 0.5, 0])).toBe("rgb(255 128 0)");
  });
});
