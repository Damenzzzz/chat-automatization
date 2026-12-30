import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Schemas } from "@/lib/api/client";

import { Metrics } from "./metrics";

const CURRENT = {
  dialogs: 20,
  bot_resolved: 15,
  bot_resolved_share: 0.75,
  leads: 4,
  leads_total_kzt: 100000,
  spent_kzt: 2000,
  ratings: 8,
  helpful: 6,
  helpful_share: 0.75,
};

function renderMetrics(current: Partial<typeof CURRENT> | { helpful_share: null }) {
  render(
    <Metrics
      data={
        {
          current: { ...CURRENT, ...current },
          change_percent: {},
        } as unknown as Schemas["OverviewOut"]
      }
      days={7}
    />,
  );
}

describe("Metrics", () => {
  it("показывает, скольким покупателям помог бот", () => {
    renderMetrics({ bot_resolved_share: 0.5 });
    expect(screen.getByText("Покупатели: бот помог")).toBeInTheDocument();
    expect(screen.getByText("75%")).toBeInTheDocument();
    expect(screen.getByText("6 из 8 оценок в чате на сайте")).toBeInTheDocument();
  });

  it("молчит об оценках, пока их мало", () => {
    renderMetrics({ helpful_share: null });
    expect(screen.queryByText("Покупатели: бот помог")).not.toBeInTheDocument();
  });
});
