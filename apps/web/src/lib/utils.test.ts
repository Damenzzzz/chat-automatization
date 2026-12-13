import { describe, expect, it } from "vitest";

import { cn } from "@/lib/utils";

describe("cn", () => {
  it("объединяет классы и пропускает ложные значения", () => {
    expect(cn("px-2", false, undefined, "text-ink")).toBe("px-2 text-ink");
  });
});
