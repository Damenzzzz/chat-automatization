import Link from "next/link";

import { buttonVariants } from "@/components/ui/button";
import { NightScreen } from "@/components/ui/night-screen";

export default function NotFound() {
  return (
    <NightScreen
      title="Такой страницы нет"
      action={
        <Link href="/overview" className={buttonVariants()}>
          Открыть кабинет
        </Link>
      }
    >
      <p>Возможно, ссылка устарела. Откройте кабинет и найдите нужный раздел в меню.</p>
    </NightScreen>
  );
}
