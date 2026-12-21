import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { HolidayForm } from "./holiday-form";
import { holidayTitle } from "./holiday-hours";

vi.mock("@/lib/api/client", () => ({ api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn() } }));

const ok = (data: unknown) =>
  Promise.resolve({ data, response: new Response(null, { status: 200 }) }) as never;

function renderForm(items: unknown[], onDone = vi.fn()) {
  vi.mocked(api.GET).mockImplementation(() => ok({ total: items.length, items }));
  render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <HolidayForm onDone={onDone} />
    </SWRConfig>,
  );
  return onDone;
}

describe("HolidayForm", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 22));
    vi.mocked(api.POST).mockReset();
    vi.mocked(api.PATCH).mockReset();
  });
  afterEach(() => vi.useRealTimers());

  it("сохраняет график новой статьёй и не пускает перепутанные часы", async () => {
    const user = userEvent.setup();
    vi.mocked(api.POST).mockImplementation(() => ok({}));
    const onDone = renderForm([]);

    await user.click(await screen.findByRole("button", { name: "Заполнить график" }));
    const eve = screen.getByRole("group", { name: /31 декабря/ });
    await user.click(within(eve).getByRole("radio", { name: "Свои часы" }));
    const end = within(eve).getByLabelText(/конец/);
    await user.clear(end);
    await user.type(end, "09:00");
    await user.click(screen.getByRole("button", { name: "Сохранить график" }));
    expect(screen.getByText("Конец дня должен быть позже начала.")).toBeInTheDocument();
    expect(api.POST).not.toHaveBeenCalled();

    await user.clear(end);
    await user.type(end, "16:00");
    await user.click(screen.getByRole("button", { name: "Сохранить график" }));
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(api.POST).toHaveBeenCalledWith("/kb", {
      body: {
        title: holidayTitle(2027),
        text: expect.stringContaining("2026: работаем с 10:00 до 16:00."),
      },
    });
  });

  it("обновляет уже созданную статью, а не плодит вторую", async () => {
    const user = userEvent.setup();
    vi.mocked(api.PATCH).mockImplementation(() => ok({}));
    renderForm([{ id: "kb-1", title: holidayTitle(2027), text: "старый" }]);

    await user.click(await screen.findByRole("button", { name: "Изменить" }));
    await user.click(screen.getByRole("button", { name: "Сохранить график" }));
    await waitFor(() => expect(api.PATCH).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.PATCH).mock.calls[0][1]).toMatchObject({
      params: { path: { chunk_id: "kb-1" } },
    });
    expect(api.POST).not.toHaveBeenCalled();
  });
});
