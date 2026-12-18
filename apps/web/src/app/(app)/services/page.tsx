import type { Metadata } from "next";

import { ServicesView } from "./view";

export const metadata: Metadata = { title: "Автоматизации" };

export default function Page() {
  return <ServicesView />;
}
