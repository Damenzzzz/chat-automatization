import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { Schemas } from "@/lib/api/client";

import { BusinessForm } from "./business-form";

vi.mock("@/lib/api/client", () => ({
  api: {
    PATCH: vi.fn(),
  },
}));

vi.mock("@/lib/niches", () => ({
  useNiches: () => ({ niches: [], titles: ["Цветы и подарки"] }),
}));

const shop: Schemas["ShopOut"] = {
  id: "shop-1",
  name: "Цветы Пион",
  niche: "Цветы и подарки",
  city: "Алматы",
  links: { instagram: null, website: null, two_gis: null, kaspi: null },
  reply_templates: [],
  bot_paused: false,
  onboarding_step: 5,
  status: "active",
};

describe("BusinessForm", () => {
  it("проверяет пробельное название магазина и привязывает ошибку через aria-invalid и aria-describedby", async () => {
    const user = userEvent.setup();

    render(<BusinessForm shop={shop} saveLabel="Сохранить" onDone={vi.fn()} />);

    const nameInput = screen.getByLabelText("Название магазина или компании");
    await user.clear(nameInput);
    await user.type(nameInput, "   ");
    fireEvent.submit(nameInput.closest("form")!);

    expect(nameInput).toHaveAttribute("aria-invalid", "true");
    expect(nameInput).toHaveAccessibleDescription(
      "Так бот будет представляться покупателям. Введите название (от 2 символов).",
    );

    await user.type(nameInput, "Пион");
    expect(nameInput).not.toHaveAttribute("aria-invalid");
  });
});
