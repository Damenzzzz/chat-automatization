import type { Metadata } from "next";

import { BotView } from "./view";

export const metadata: Metadata = { title: "Сборка бота" };

export default function Page() {
  return <BotView />;
}
