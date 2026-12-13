import type { Metadata } from "next";

import { KnowledgeView } from "./view";

export const metadata: Metadata = { title: "База знаний" };

export default function Page() {
  return <KnowledgeView />;
}
