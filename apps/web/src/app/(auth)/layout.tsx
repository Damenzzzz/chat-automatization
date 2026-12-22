import Link from "next/link";

import { AuthScene } from "@/components/auth/auth-scene";
import { Wordmark } from "@/components/shell/wordmark";

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-svh flex-col bg-canvas lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <AuthScene className="h-44 shrink-0 rounded-b-[28px] bg-sky sm:h-60 lg:order-2 lg:m-3 lg:h-auto lg:rounded-[40px]" />
      <main className="relative flex flex-1 flex-col bg-paper px-5 pt-5 pb-8 max-lg:-mt-7 max-lg:rounded-t-[28px] sm:px-10 sm:pt-10 lg:order-1">
        <Link href="/" aria-label="Satushy, на главную" className="self-start">
          <Wordmark />
        </Link>
        <div className="flex flex-1 items-start pt-6 lg:items-center lg:py-10">
          <div className="w-full max-w-sm">{children}</div>
        </div>
      </main>
    </div>
  );
}
