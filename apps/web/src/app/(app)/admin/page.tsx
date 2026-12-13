import type { Metadata } from "next";

import { AdminView } from "./view";

export const metadata: Metadata = { title: "Администрирование" };

export default function Page() {
  return <AdminView />;
}
