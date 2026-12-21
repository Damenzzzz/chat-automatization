import type { Metadata } from "next";

import { IntegrationsView } from "./view";

export const metadata: Metadata = { title: "Интеграции" };

export default function Page() {
  return <IntegrationsView />;
}
