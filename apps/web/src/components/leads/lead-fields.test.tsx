import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { NextStepButton, RemindField } from "./lead-fields";
import type { LeadRow } from "./use-lead";

const baseLead: LeadRow = {
  id: "lead-1",
  number: "101",
  conversation_id: "conv-1",
  customer_id: null,
  appointment_id: null,
  channel: "whatsapp",
  status: "in_progress",
  cancel_reason: null,
  assignee_id: null,
  assignee_name: null,
  contact_name: "Алия",
  contact_phone: "+77001234567",
  address: null,
  delivery_at: null,
  delivery_note: null,
  comment: null,
  items: [],
  total_kzt: 15000,
  remind_at: "2020-01-01T10:00:00Z",
  note: null,
  tags: [],
  created_at: "2026-05-01T10:00:00Z",
  updated_at: "2026-05-01T10:00:00Z",
};

describe("RemindField", () => {
  it("связывает предупреждение о просрочке с полем, отделяет кнопку очистки от label и возвращает фокус", async () => {
    const user = userEvent.setup();
    const save = vi.fn().mockResolvedValue(undefined);

    render(<RemindField lead={baseLead} save={save} labelled />);

    const input = screen.getByLabelText("Напомнить");
    const clear = screen.getByRole("button", { name: "Убрать напоминание" });

    expect(input.closest("label")).toBeNull();
    expect(clear.closest("label")).toBeNull();
    expect(input).toHaveAccessibleDescription("Пора напомнить");

    await user.click(clear);
    expect(save).toHaveBeenCalledWith({ remind_at: null });
    expect(input).toHaveFocus();
  });

  it("связывает подсказку закрытой заявки через aria-describedby и отключает поле", () => {
    render(
      <RemindField
        lead={{ ...baseLead, status: "done", remind_at: null }}
        save={vi.fn()}
        labelled
      />,
    );

    const input = screen.getByLabelText("Напомнить");
    expect(input).toBeDisabled();
    expect(input).toHaveAccessibleDescription("Напоминание ставится только на открытую заявку.");
  });
});

describe("NextStepButton", () => {
  it("переводит новую заявку в работу одним нажатием", async () => {
    const save = vi.fn().mockResolvedValue(undefined);
    render(<NextStepButton lead={{ ...baseLead, status: "new" }} save={save} />);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Взять в работу: заявка 101" }));
    expect(save).toHaveBeenCalledWith({ status: "in_progress" });
  });

  it("у закрытой заявки кнопки нет", () => {
    render(<NextStepButton lead={{ ...baseLead, status: "done" }} save={vi.fn()} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
