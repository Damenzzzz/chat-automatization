import type { Metadata } from "next";

import { ScheduleView } from "./view";

export const metadata: Metadata = { title: "Запись" };

export default function SchedulePage() {
  return <ScheduleView />;
}
