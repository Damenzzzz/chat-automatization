import type { Metadata } from "next";

import { TendersView } from "./view";

export const metadata: Metadata = { title: "Закупки" };

export default function TendersPage() {
  return <TendersView />;
}
