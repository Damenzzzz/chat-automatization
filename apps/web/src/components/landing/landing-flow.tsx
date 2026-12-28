"use client";

import { useEffect } from "react";

import {
  buildSpans,
  carry,
  clamp,
  clockAt,
  createSwipe,
  ease,
  locate,
  neighbour,
  route,
  settle,
  type Span,
} from "./flow";

const GLIDE = 1000;
/** Раньше этого срока второй жест в ту же сторону — ещё тот же самый. */
const HOLD = 320;
const DRIFT = 0.72;
const RADIUS = 40;
const SHADE = 0.24;
/** Остаток раздела меньше этой доли экрана проезжает вместе с переходом. */
const SLACK = 0.15;
const FIELD = "input, textarea, select, [contenteditable='true']";
const PRESSABLE = `a, button, summary, [role="button"], [tabindex="0"], ${FIELD}`;
const KEYS: Record<string, number> = {
  ArrowDown: 1,
  PageDown: 1,
  " ": 1,
  ArrowUp: -1,
  PageUp: -1,
};

type Stop = {
  el: HTMLElement;
  /** Лист, который наезжает на предыдущий раздел. У отрезков дня его нет: там общая сцена. */
  pin: HTMLElement | null;
  sheet: HTMLElement | null;
  dim: HTMLElement | null;
  inner: HTMLElement;
  clock: HTMLElement | null;
  hour: number;
};

function find(root: ParentNode, name: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-flow-${name}]`);
}

function readStops(): Stop[] {
  return [...document.querySelectorAll<HTMLElement>("[data-stop]")].map((el) => ({
    el,
    pin: find(el, "pin"),
    sheet: find(el, "sheet"),
    dim: find(el, "dim"),
    inner: find(el, "inner") ?? (el.firstElementChild as HTMLElement),
    clock: find(el, "clock"),
    hour: Number(el.dataset.hour ?? 0),
  }));
}

/** Прокрутка внутри вложенной области, если ей ещё есть куда ехать. */
function nested(target: EventTarget | null, delta: number): boolean {
  let el = target instanceof HTMLElement ? target : null;
  for (; el && el !== document.body; el = el.parentElement) {
    if (el.scrollHeight - el.clientHeight < 2) continue;
    if (!/auto|scroll/.test(getComputedStyle(el).overflowY)) continue;
    const room =
      delta > 0 ? el.scrollTop < el.scrollHeight - el.clientHeight - 1 : el.scrollTop > 1;
    if (room) return true;
  }
  return false;
}

function start(): () => void {
  const root = document.documentElement;
  const stops = readStops();
  const scene = find(document, "scene");
  const sceneDim = find(document, "scene-dim");
  const lastDay = stops.findLastIndex((stop) => !stop.sheet);
  const swipe = createSwipe();

  let spans: Span[] = [];
  let view = 0;
  let glide: { to: number; at: number; time: number; path: (ms: number) => number } | null = null;
  let speed = 0;
  let soft: number | null = null;
  let direction = 1;
  let lastY = window.scrollY;
  let edgeAt = 0;
  let lastFrame = 0;
  let handle = 0;
  let idle = 0;
  let touching = false;
  let touchedAt: number | null = null;
  let landing = false;
  let painted = -1;

  const locked = () => document.querySelector("dialog[open]") !== null;
  const jump = (top: number) => window.scrollTo({ top, behavior: "instant" });

  function wake() {
    if (handle || !spans.length) return;
    lastFrame = performance.now();
    handle = requestAnimationFrame(frame);
  }

  function measure() {
    view = window.innerHeight;
    for (const { pin } of stops) {
      pin?.style.setProperty("--pin", `${Math.min(0, view - pin.offsetHeight)}px`);
    }
    const starts = stops.map(({ el }) => el.getBoundingClientRect().top + window.scrollY);
    const before = spans;
    spans = buildSpans(starts, root.scrollHeight, view);
    const moved = before.some(({ start }, i) => Math.abs(start - spans[i].start) > 1);
    if (moved && !touching) {
      if (glide) go(carry(glide.to, before, spans));
      else {
        soft = null;
        const to = carry(lastY, before, spans);
        if (Math.abs(to - window.scrollY) >= 1) jump(to);
        lastY = to;
      }
    }
    wake();
  }

  function go(to: number, time = GLIDE) {
    if (Math.abs(to - window.scrollY) < 1) return;
    soft = null;
    const from = window.scrollY;
    glide = { to, at: performance.now(), time, path: route(from, to, glide ? speed : 0, time) };
    wake();
  }

  /** Новый жест посреди перехода: дальше на один раздел или сразу обратно. */
  function hop(way: number) {
    if (!glide) return;
    const y = window.scrollY;
    if (Math.sign(glide.to - y) !== way) {
      const back = neighbour(y, spans, way, view * SLACK);
      if (back !== null) go(back);
      return;
    }
    if (performance.now() - glide.at < HOLD || Math.abs(glide.to - y) > view) return;
    const next = neighbour(glide.to, spans, way, view * SLACK);
    if (next !== null) go(next);
  }

  function clear(index: number) {
    const stop = stops[index];
    if (!stop) return;
    for (const el of [stop.inner, stop.sheet, stop.dim]) {
      if (!el) continue;
      el.style.transform = el.style.opacity = el.style.borderRadius = el.style.willChange = "";
    }
    if (stop.clock) setClock(stop.clock, clockAt(0, stop.hour, 1));
    if (index === lastDay && scene && sceneDim) {
      scene.style.transform = sceneDim.style.opacity = "";
    }
  }

  function setClock(clock: HTMLElement, text: string) {
    const node = clock.firstChild;
    if (node && node.nodeValue !== text) node.nodeValue = text;
  }

  /** Текст поверх сцены почти стоит на месте и сменяется, а не уезжает вместе со страницей. */
  function paintText(stop: Stop, away: number, opacity: number) {
    stop.inner.style.willChange = "transform, opacity";
    stop.inner.style.transform = `translate3d(0, ${(away * view * DRIFT).toFixed(1)}px, 0)`;
    stop.inner.style.opacity = clamp(opacity, 0, 1).toFixed(3);
  }

  function paint(index: number, progress: number) {
    if (painted >= 0 && (painted !== index || progress === 0)) {
      clear(painted);
      clear(painted + 1);
      painted = -1;
    }
    const leaving = stops[index];
    const coming = stops[index + 1];
    if (progress <= 0 || progress >= 1 || !coming) return;
    painted = index;

    const back = `translate3d(0, ${(-progress * view * 0.1).toFixed(1)}px, 0)`;
    const shade = (progress * SHADE).toFixed(3);
    if (leaving.sheet && leaving.dim) {
      leaving.sheet.style.willChange = "transform";
      leaving.sheet.style.transform = back;
      leaving.dim.style.opacity = shade;
    } else {
      paintText(leaving, progress, 1 - progress / 0.42);
      if (coming.sheet && scene && sceneDim) {
        scene.style.transform = back;
        sceneDim.style.opacity = shade;
      }
    }

    if (coming.sheet) {
      const corner = (Math.min(1, (1 - progress) * 5) * RADIUS).toFixed(1);
      coming.sheet.style.borderRadius = `${corner}px ${corner}px 0 0`;
      coming.inner.style.willChange = "transform";
      coming.inner.style.transform = `translate3d(0, ${((1 - progress) * view * 0.14).toFixed(1)}px, 0)`;
    } else {
      paintText(coming, progress - 1, (progress - 0.5) / 0.42);
      if (coming.clock) {
        const run = ease((progress - 0.4) / 0.6);
        setClock(coming.clock, clockAt(leaving.hour, coming.hour, run));
      }
    }
  }

  function frame(now: number) {
    handle = 0;
    const seconds = Math.min(0.05, Math.max(0, now - lastFrame) / 1000);
    lastFrame = now;
    if (glide) {
      const passed = now - glide.at;
      jump(glide.path(passed));
      speed = (glide.path(passed + 8) - glide.path(passed - 8)) / 16;
      if (passed >= glide.time) {
        glide = null;
        speed = 0;
        edgeAt = now;
      }
    } else if (soft !== null) {
      const next = window.scrollY + (soft - window.scrollY) * (1 - Math.exp(-seconds * 13));
      if (Math.abs(soft - next) < 0.6) {
        jump(soft);
        soft = null;
      } else jump(next);
    }
    const y = window.scrollY;
    if (Math.abs(y - lastY) > 0.5) direction = Math.sign(y - lastY);
    lastY = y;
    const { index, progress } = locate(y, spans);
    paint(index, progress);
    if (glide || soft !== null) handle = requestAnimationFrame(frame);
  }

  function rest() {
    window.clearTimeout(idle);
    idle = window.setTimeout(() => {
      if (glide || soft !== null || touching || locked()) return;
      const to = settle(window.scrollY, spans, direction, touchedAt, view * SLACK);
      touchedAt = null;
      if (to !== null) go(to, 850);
    }, 110);
  }

  function onWheel(event: WheelEvent) {
    if (locked() || event.ctrlKey || event.shiftKey || !event.deltaY) return;
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    if (nested(event.target, event.deltaY)) return;
    event.preventDefault();
    const delta = event.deltaY * (event.deltaMode === 1 ? 18 : event.deltaMode === 2 ? view : 1);
    const { fresh, starts } = swipe(delta, event.timeStamp);
    if (glide) {
      if (starts) hop(Math.sign(delta));
      return;
    }

    const now = performance.now();
    const y = soft ?? window.scrollY;
    const to = neighbour(y, spans, delta, view * SLACK);
    if (to !== null) {
      if (fresh && Math.abs(delta) >= 2 && now - edgeAt > 160) go(to);
      return;
    }
    // Инерция прошлого жеста не должна проматывать высокий раздел, на который только что приехали.
    if (!fresh && now - edgeAt < 700) return;
    const span = spans[locate(y, spans).index];
    soft = clamp(y + delta, span.start, span.end);
    if (soft === span.start || soft === span.end) edgeAt = now + 200;
    wake();
  }

  function onKey(event: KeyboardEvent) {
    const way = event.key === " " && event.shiftKey ? -1 : KEYS[event.key];
    if (!way || event.defaultPrevented || locked()) return;
    if (event.metaKey || event.altKey || event.ctrlKey) return;
    const target = event.target as HTMLElement;
    if (target.closest?.(event.key === " " ? PRESSABLE : FIELD)) return;
    if (glide) {
      event.preventDefault();
      if (!event.repeat) hop(way);
      return;
    }
    const to = neighbour(window.scrollY, spans, way, view * SLACK);
    if (to !== null) {
      event.preventDefault();
      go(to);
      return;
    }
    if (event.key.startsWith("Arrow")) return;
    // Страница вниз в высоком разделе не должна перескочить его конец.
    const { start: from, end } = spans[locate(window.scrollY, spans).index];
    event.preventDefault();
    go(clamp(window.scrollY + way * view * 0.85, from, end), 600);
  }

  function placeOf(hash: string): { target: HTMLElement; to: number } | null {
    const target = hash.length > 1 ? document.getElementById(hash.slice(1)) : null;
    if (!target || target.tagName === "MAIN") return null;
    const index = stops.findIndex(({ el }) => el.contains(target) || target.contains(el));
    return index < 0 ? null : { target, to: spans[index].start };
  }

  function onAnchor(event: MouseEvent) {
    const link = (event.target as Element).closest?.<HTMLAnchorElement>('a[href^="#"]');
    if (!link || event.defaultPrevented || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const place = placeOf(link.hash);
    if (!place) return;
    event.preventDefault();
    history.replaceState(null, "", link.hash);
    const far = Math.abs(place.to - window.scrollY) / Math.max(1, view);
    go(place.to, clamp(GLIDE + (far - 1) * 160, GLIDE, 1900));
    landing = true;
    place.target.tabIndex = -1;
    place.target.style.outline = "none";
    place.target.focus({ preventScroll: true });
    landing = false;
  }

  /** Tab сам прокручивает к ссылке, но останавливается между разделами. Ставим раздел на место. */
  function onFocus(event: FocusEvent) {
    const target = event.target as HTMLElement;
    if (landing || locked() || !target.matches?.(":focus-visible")) return;
    const index = stops.findIndex(({ el }) => el.contains(target));
    if (index < 0) return;
    const { start: from, end } = spans[index];
    const frameTop = (stops[index].pin ?? stops[index].el).getBoundingClientRect().top;
    const inside = target.getBoundingClientRect().top - frameTop;
    const y = window.scrollY;
    const seen = from + inside > y + 90 && from + inside < y + view - 120;
    if (y >= from && y <= end && seen) return;
    glide = null;
    go(clamp(from + inside - view / 2, from, end), 700);
  }

  const onScroll = () => {
    wake();
    rest();
  };
  const onTouch = () => {
    touching = true;
    touchedAt = window.scrollY;
    glide = null;
    soft = null;
  };
  const onRelease = () => {
    if (!touching) return;
    touching = false;
    rest();
  };
  /** Полосу прокрутки тянут мышью: пока держат, страницу не доводим. `mouseup` от неё не приходит. */
  const onGrab = (event: MouseEvent) => {
    if (event.target !== root || event.clientX < root.clientWidth) return;
    touching = true;
    glide = null;
    soft = null;
  };
  const onResize = () => {
    measure();
    rest();
  };

  root.dataset.flow = "";
  measure();
  const opened = placeOf(window.location.hash);
  if (opened) jump(opened.to);
  else {
    const to = settle(window.scrollY, spans, -1);
    if (to !== null) jump(to);
  }

  const watcher = new ResizeObserver(measure);
  for (const { inner } of stops) watcher.observe(inner);
  const off = new AbortController();
  const passive = { passive: true, signal: off.signal };
  const plain = { signal: off.signal };
  window.addEventListener("resize", onResize, plain);
  window.addEventListener("mousedown", onGrab, plain);
  window.addEventListener("mouseup", onRelease, plain);
  window.addEventListener("mousemove", (event) => event.buttons || onRelease(), passive);
  window.addEventListener("wheel", onWheel, { passive: false, signal: off.signal });
  window.addEventListener("keydown", onKey, plain);
  document.addEventListener("focusin", onFocus, plain);
  document.addEventListener("click", onAnchor, plain);
  window.addEventListener("scroll", onScroll, passive);
  window.addEventListener("touchstart", onTouch, passive);
  window.addEventListener("touchend", onRelease, passive);
  window.addEventListener("touchcancel", onRelease, passive);

  return () => {
    off.abort();
    watcher.disconnect();
    cancelAnimationFrame(handle);
    window.clearTimeout(idle);
    stops.forEach((_, index) => clear(index));
    for (const { pin } of stops) pin?.style.removeProperty("--pin");
    delete root.dataset.flow;
  };
}

/**
 * Плавная смена разделов: одно движение колеса, свайп или клавиша — один раздел. Без скриптов и при
 * «уменьшении движения» страница прокручивается как обычная.
 */
export function LandingFlow() {
  useEffect(() => {
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    let stop = calm.matches ? null : start();
    const change = () => {
      stop?.();
      stop = calm.matches ? null : start();
    };
    calm.addEventListener("change", change);
    return () => {
      calm.removeEventListener("change", change);
      stop?.();
    };
  }, []);
  return null;
}
