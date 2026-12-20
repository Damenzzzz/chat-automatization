import type { Metadata } from "next";

import { CustomersView } from "./view";

export const metadata: Metadata = { title: "Покупатели" };

export default function CustomersPage() {
  return <CustomersView />;
}
