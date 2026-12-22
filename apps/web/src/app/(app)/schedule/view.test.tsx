import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SWRConfig } from "swr";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "@/lib/api/client";

import { ScheduleView } from "./view";

const replaceMock = vi.fn();
let currentSearch = "";
const { session } = vi.hoisted(() => ({ session: { isOwner: true } }));

vi.mock("@/lib/api/client", () => ({
  api: { GET: vi.fn(), POST: vi.fn(), PATCH: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: replaceMock }),
  useSearchParams: () => new URLSearchParams(currentSearch),
}));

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
  id: "a1",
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
  lead_id: null,
};

function ok(data: unknown) {
  return Promise.resolve({ data, response: new Response(null, { status: 200 }) }) as never;
}

function serve(staff: unknown[], appointments: unknown[] = []) {
  vi.mocked(api.GET).mockImplementation(((path: string) => {
    if (path === "/booking/settings") return ok(RULES);
    if (path === "/booking/staff") return ok(staff);
    if (path === "/products") return ok({ total: 0, items: [] });
    if (path === "/booking/appointments") return ok(appointments);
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
    currentSearch = `day=${DAY}`;
    session.isOwner = true;
    vi.mocked(api.GET).mockReset();
    vi.mocked(api.PATCH).mockReset();
    replaceMock.mockReset();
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
    const dialog = await screen.findByRole("dialog", { name: "Стрижка" });
    await user.click(within(dialog).getByRole("button", { name: "Клиент пришёл" }));
    expect(api.PATCH).toHaveBeenCalledWith("/booking/appointments/{appointment_id}", {
      params: { path: { appointment_id: "a1" } },
      body: { status: "done" },
    });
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
});
