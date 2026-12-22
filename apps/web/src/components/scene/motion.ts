export type Spring = { value: number; speed: number };

/**
 * Пружина без перелёта: мягко трогается и мягко садится, путь не зависит от частоты кадров.
 * `smooth` — примерно за сколько секунд доедет до цели.
 */
export function follow(spring: Spring, goal: number, smooth: number, seconds: number) {
  const rate = 2 / Math.max(0.0001, smooth);
  const away = spring.value - goal;
  const pull = (spring.speed + rate * away) * seconds;
  const fade = Math.exp(-rate * seconds);
  spring.speed = (spring.speed - rate * pull) * fade;
  spring.value = goal + (away + pull) * fade;
}

export function snap(spring: Spring, goal: number) {
  spring.value = goal;
  spring.speed = 0;
}

export function moving(spring: Spring, goal: number, step = 0.0004): boolean {
  return Math.abs(spring.value - goal) > step || Math.abs(spring.speed) > step * 4;
}

const FINE = 1;
const SLOW_MS = 21;
const PAUSE_MS = 400;

/** Плотность пикселей: если кадры подолгу не успевают за экраном, снижается по шагу. */
export function createQuality(start: number) {
  let ratio = start;
  let slow = 0;
  return {
    get ratio() {
      return ratio;
    },
    /** `true` — плотность изменилась. */
    note(gap: number): boolean {
      if (gap > PAUSE_MS) return false;
      slow = gap > SLOW_MS ? slow + 1 : Math.max(0, slow - 0.5);
      if (slow < 20 || ratio <= FINE) return false;
      slow = 0;
      ratio = Math.max(FINE, ratio - 0.35);
      return true;
    },
  };
}
