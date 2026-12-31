/** Своё фото магазина API отдаёт путём без адреса: кабинет ходит за ним через `/api`. */
export function imageUrl(src: string): string {
  return src.startsWith("/") ? `/api${src}` : src;
}
