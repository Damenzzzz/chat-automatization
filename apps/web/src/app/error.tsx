"use client";

import { Button } from "@/components/ui/button";
import { NightScreen } from "@/components/ui/night-screen";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <NightScreen
      title="Страница не открылась"
      action={<Button onClick={reset}>Попробовать снова</Button>}
    >
      <p>
        Ваши данные в порядке, бот продолжает отвечать покупателям. Откройте страницу ещё раз, а
        если не получится, обновите вкладку через минуту.
      </p>
    </NightScreen>
  );
}
