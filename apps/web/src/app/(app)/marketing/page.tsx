import type { Metadata } from "next";

import { MarketingView } from "./view";

export const metadata: Metadata = { title: "Рассылки" };

export default function MarketingPage() {
  return <MarketingView />;
}
