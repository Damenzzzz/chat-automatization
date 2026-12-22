export type Rgb = [number, number, number];

export type Daylight = {
  zenith: Rgb;
  horizon: Rgb;
  ground: Rgb;
  key: Rgb;
  keyPower: number;
  fill: number;
  lamp: number;
  stars: number;
  /** Высота солнца над горизонтом: 1 — полдень, ниже 0 — ушло под землю. */
  sun: number;
  /** Положение солнца слева направо, от -1 до 1. */
  arc: number;
};

type Stop = Omit<Daylight, "sun" | "arc"> & { hour: number };

function hex(value: number): Rgb {
  return [((value >> 16) & 255) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255];
}

const NIGHT: Omit<Stop, "hour"> = {
  zenith: hex(0x15205c),
  horizon: hex(0x35509a),
  ground: hex(0x3e5a72),
  key: hex(0x9db4ff),
  keyPower: 0.9,
  fill: 0.75,
  lamp: 1,
  stars: 1,
};

const DAY: Omit<Stop, "hour"> = {
  zenith: hex(0x14b0d2),
  horizon: hex(0xbdeaf2),
  ground: hex(0x9dbb86),
  key: hex(0xfff3d6),
  keyPower: 3,
  fill: 1.5,
  lamp: 0.3,
  stars: 0,
};

const STOPS: Stop[] = [
  { hour: 0, ...NIGHT },
  { hour: 5, ...NIGHT },
  {
    hour: 6.6,
    zenith: hex(0x4f95d6),
    horizon: hex(0xffe0bb),
    ground: hex(0x8a9d84),
    key: hex(0xffd9a8),
    keyPower: 2.2,
    fill: 1.1,
    lamp: 0.5,
    stars: 0.15,
  },
  { hour: 8.5, ...DAY },
  { hour: 17, ...DAY },
  {
    hour: 19.4,
    zenith: hex(0x3c62b6),
    horizon: hex(0xffc3a0),
    ground: hex(0x8c9a86),
    key: hex(0xffbf90),
    keyPower: 2.3,
    fill: 1,
    lamp: 0.7,
    stars: 0.1,
  },
  { hour: 21.3, ...NIGHT },
  { hour: 24, ...NIGHT },
];

const SUNRISE = 5.8;
const SUNSET = 20.2;

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
}

export function wrapHour(hour: number): number {
  return ((hour % 24) + 24) % 24;
}

export function daylightAt(hour: number): Daylight {
  const h = wrapHour(hour);
  const next = STOPS.findIndex((stop) => stop.hour > h);
  const b = STOPS[next];
  const a = STOPS[next - 1];
  const raw = (h - a.hour) / (b.hour - a.hour);
  const t = raw * raw * (3 - 2 * raw);
  const progress = (h - SUNRISE) / (SUNSET - SUNRISE);
  return {
    zenith: mixRgb(a.zenith, b.zenith, t),
    horizon: mixRgb(a.horizon, b.horizon, t),
    ground: mixRgb(a.ground, b.ground, t),
    key: mixRgb(a.key, b.key, t),
    keyPower: mix(a.keyPower, b.keyPower, t),
    fill: mix(a.fill, b.fill, t),
    lamp: mix(a.lamp, b.lamp, t),
    stars: mix(a.stars, b.stars, t),
    sun: Math.sin(progress * Math.PI),
    arc: progress * 2 - 1,
  };
}

export function isDark(hour: number): boolean {
  return daylightAt(hour).stars > 0.5;
}

export function css([r, g, b]: Rgb): string {
  return `rgb(${Math.round(r * 255)} ${Math.round(g * 255)} ${Math.round(b * 255)})`;
}
