import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";
import { nav } from "@/test/navigation";

import { ScheduleView } from "./view";

const { session } = vi.hoisted(() => ({ session: { isOwner: true } }));

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() },
}));

vi.mock("next/navigation", async () =>
  (await import("@/test/navigation")).navigationModule("/schedule"),
);

const replaceMock = nav.replace;

vi.mock("@/components/shell/session", () => ({ useSession: () => session }));

const DAY = "2026-12-23";
const RULES = {
  enabled: true,
  step_min: 30,
  lead_min: 60,
  horizon_days: 14,
  buffer_min: 0,
  default_duration_min: 60,
  auto_confirm: true,
  timezone: "Asia/Almaty",
};
const STAFF = {
  id: "s1",
  name: "Айгуль",
  is_active: true,
  position: 0,
  product_ids: [],
  hours: [{ weekday: 2, start: "10:00:00", end: "19:00:00" }],
  exceptions: [],
};
const VISIT = {
  id: "4a7f1c2e-0000-4000-8000-0000000000a1",
  number: "a1b2c3d4",
  staff_id: "s1",
  product_id: null,
  service_name: "Стрижка",
  customer_name: "Алия",
  customer_phone: "+77011234567",
  note: null,
  day: DAY,
  start: "12:00",
  end: "13:00",
  starts_at: `${DAY}T12:00:00+05:00`,
  ends_at: `${DAY}T13:00:00+05:00`,
  status: "booked",
  created_by: "bot",
  conversation_id: "c1",
  lead_id: "4a7f1c2e-0000-4000-8000-000000000002",
  customer_id: "4a7f1c2e-0000-4000-8000-000000000003",
};
const LINKED = "4a7f1c2e-0000-4000-8000-000000000001";

function ok(data: unknown) {
  return Promise.resolve({ data, response: new Response(null, { status: 200 }) }) as never;
}

function missing(code: string) {
  return Promise.resolve({
    error: { detail: code },
    response: new Response(null, { status: 404 }),
  }) as never;
}

function serve(
  staff: unknown[],
  appointments: unknown[] = [],
  extra: Record<string, () => unknown> = {},
) {
  vi.mocked(api.GET).mockImplementation(((
    path: string,
    options?: { params?: { query?: { first?: string } } },
  ) => {
    if (extra[path]) return extra[path]();
    if (path === "/booking/settings") return ok(RULES);
    if (path === "/booking/staff") return ok(staff);
    if (path === "/products") return ok({ total: 0, items: [] });
    if (path === "/booking/appointments") {
      const first = options?.params?.query?.first;
      return ok(appointments.filter((item) => (item as { day: string }).day === first));
    }
    return ok(null);
  }) as never);
}

function renderSchedule() {
  return render(
    <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
      <ScheduleView />
    </SWRConfig>,
  );
}

describe("ScheduleView", () => {
  beforeEach(() => {
    nav.reset(`day=${DAY}`);
    session.isOwner = true;
    vi.mocked(api.GET).mockReset();
    vi.mocked(api.PATCH).mockReset();
    vi.mocked(api.POST).mockReset();
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
      this.dispatchEvent(new Event("close"));
    };
  });

  it("без мастеров зовёт добавить мастера", async () => {
    const user = userEvent.setup();
    serve([]);
    renderSchedule();
    expect(await screen.findByText("Добавьте мастера")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Перейти к мастерам и правилам" }));
    expect(replaceMock).toHaveBeenCalledWith(`/schedule?day=${DAY}&tab=settings`, {
      scroll: false,
    });
  });

  it("показывает запись в сетке и отмечает, что клиент пришёл", async () => {
    const user = userEvent.setup();
    serve([STAFF], [VISIT]);
    vi.mocked(api.PATCH).mockReturnValue(ok({ ...VISIT, status: "done" }));
    renderSchedule();
    const grid = await screen.findByRole("region", { name: /Расписание на Ср, 23\.12/ });
    const visit = within(grid).getByRole("button", { name: /12:00–13:00, Стрижка, Алия/ });
    expect(
      within(grid).getByRole("button", { name: "Записать к мастеру Айгуль на 14:00" }),
    ).toBeInTheDocument();
    expect(
      within(grid).queryByRole("button", { name: "Записать к мастеру Айгуль на 12:00" }),
    ).not.toBeInTheDocument();

    visit.focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toHaveAccessibleName("Записать к мастеру Айгуль на 13:00");

    await user.click(visit);
    expect(nav.push).toHaveBeenCalledWith(`/schedule?day=${DAY}&id=${VISIT.id}`, { scroll: false });
    const dialog = await screen.findByRole("dialog", { name: "Стрижка" });
    expect(within(dialog).getByRole("link", { name: "Заявка по этому визиту" })).toHaveAttribute(
      "href",
      `/leads?id=${VISIT.lead_id}`,
    );
    expect(within(dialog).getByRole("link", { name: "Карточка покупателя" })).toHaveAttribute(
      "href",
      `/customers?id=${VISIT.customer_id}`,
    );
    await user.click(within(dialog).getByRole("button", { name: "Клиент пришёл" }));
    expect(api.PATCH).toHaveBeenCalledWith("/booking/appointments/{appointment_id}", {
      params: { path: { appointment_id: VISIT.id } },
      body: { status: "done" },
    });
  });

  it("по ссылке открывает день визита и сам визит, а после закрытия чистит адрес", async () => {
    const user = userEvent.setup();
    const other = { ...VISIT, id: LINKED, day: "2026-12-26", start: "15:00", end: "16:00" };
    serve([STAFF], [VISIT, other], {
      "/booking/appointments/{appointment_id}": () => ok(other),
    });
    nav.reset(`day=${DAY}&id=${LINKED}`);
    renderSchedule();

    const dialog = await screen.findByRole("dialog", { name: "Стрижка" });
    expect(nav.replace).toHaveBeenCalledWith(`/schedule?day=2026-12-26&id=${LINKED}`, {
      scroll: false,
    });
    expect(within(dialog).getByText("15:00–16:00")).toBeInTheDocument();

    await user.click(within(dialog).getByRole("button", { name: "Закрыть" }));
    expect(nav.search).toBe("day=2026-12-26");
    expect(screen.queryByRole("dialog", { name: "Стрижка" })).toBeNull();
  });

  it("говорит, что записи нет, если ссылка устарела", async () => {
    const user = userEvent.setup();
    serve([STAFF], [VISIT], {
      "/booking/appointments/{appointment_id}": () => missing("appointment_not_found"),
    });
    nav.reset(`day=${DAY}&id=${LINKED}`);
    renderSchedule();

    expect(await screen.findByText("Такой записи нет")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Закрыть" }));
    expect(nav.search).toBe(`day=${DAY}`);
    expect(screen.queryByText("Такой записи нет")).toBeNull();
  });

  it("«Записать» из карточки покупателя открывает новую запись с его контактами", async () => {
    const user = userEvent.setup();
    const customer = VISIT.customer_id;
    serve([STAFF], [], {
      "/customers/{customer_id}": () =>
        ok({ id: customer, name: "Айгерим", phone: "+77015550101" }),
    });
    vi.mocked(api.POST).mockReturnValue(ok({ ...VISIT, id: "new" }));
    nav.reset(`day=${DAY}&customer=${customer}`);
    renderSchedule();

    const dialog = await screen.findByRole("dialog", { name: "Новая запись" });
    expect(within(dialog).getByDisplayValue("Айгерим")).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: /Записать|Создать|Сохранить/ }));
    expect(api.POST).toHaveBeenCalledWith("/booking/appointments", {
      body: expect.objectContaining({ customer_id: customer, customer_name: "Айгерим" }),
    });
    expect(nav.search).toBe(`day=${DAY}`);
  });

  it("показывает ошибку загрузки с повтором", async () => {
    vi.mocked(api.GET).mockImplementation(
      () =>
        Promise.resolve({
          error: { detail: "internal" },
          response: new Response(null, { status: 500 }),
        }) as never,
    );
    renderSchedule();
    expect(await screen.findByRole("button", { name: "Попробовать снова" })).toBeInTheDocument();
  });

  it("другое окно в сетке меняет время новой записи, а набранное про клиента остаётся", async () => {
    const user = userEvent.setup();
    serve([STAFF]);
    renderSchedule();
    const grid = await screen.findByRole("region", { name: /Расписание на Ср, 23\.12/ });
    const slot = (time: string) =>
      within(grid).getByRole("button", { name: `Записать к мастеру Айгуль на ${time}` });
    await user.click(slot("14:00"));
    const dialog = await screen.findByRole("dialog", { name: "Новая запись" });
    await user.type(within(dialog).getByLabelText(/Имя/), "Алия");

    await user.click(slot("16:00"));
    expect(within(dialog).getByLabelText(/Имя/)).toHaveValue("Алия");
    vi.mocked(api.POST).mockReturnValue(ok({ ...VISIT, id: "new" }));
    await user.click(within(dialog).getByRole("button", { name: /Записать|Создать|Сохранить/ }));
    expect(api.POST).toHaveBeenCalledWith("/booking/appointments", {
      body: expect.objectContaining({ day: DAY, start: "16:00", customer_name: "Алия" }),
    });
  });

  it("не закрывает новую запись с набранным без вопроса", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    serve([STAFF]);
    renderSchedule();
    await user.click(
      await screen.findByRole("button", { name: "Записать к мастеру Айгуль на 14:00" }),
    );
    const dialog = await screen.findByRole("dialog", { name: "Новая запись" });
    await user.type(within(dialog).getByLabelText(/Имя/), "Алия");
    await user.keyboard("{Escape}");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(dialog).toBeInTheDocument();

    confirm.mockReturnValue(true);
    await user.click(within(dialog).getByRole("button", { name: "Закрыть" }));
    expect(screen.queryByRole("dialog", { name: "Новая запись" })).toBeNull();
    confirm.mockRestore();
  });

  it.each(["завтра", "2026-02-31"])("с днём «%s» в адресе открывает сегодня", async (day) => {
    serve([STAFF]);
    nav.reset(`day=${encodeURIComponent(day)}`);
    renderSchedule();
    expect(await screen.findByRole("region", { name: /Расписание на/ })).toBeInTheDocument();
  });

  it("с правками правил не переключает вкладку без вопроса", async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    serve([STAFF]);
    nav.reset(`day=${DAY}&tab=settings`);
    renderSchedule();
    const [option] = await screen.findAllByRole("checkbox");
    await user.click(option);
    await user.click(screen.getByRole("button", { name: "Расписание" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(nav.search).toContain("tab=settings");
    confirm.mockRestore();
  });
});
