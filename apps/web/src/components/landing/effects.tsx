"use client";

import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
} from "react";

import { cn } from "@/lib/utils";

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

let revealObserver: IntersectionObserver | null = null;
let revealObserved = 0;
const revealCallbacks = new WeakMap<Element, () => void>();

function observeReveal(element: HTMLElement, onShow: () => void): () => void {
  if (typeof IntersectionObserver === "undefined") {
    onShow();
    return () => {};
  }
  if (!revealObserver) {
    revealObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          revealObserver?.unobserve(entry.target);
          revealCallbacks.get(entry.target)?.();
          revealCallbacks.delete(entry.target);
        }
      },
      { rootMargin: "0px 0px -10% 0px" },
    );
  }
  revealCallbacks.set(element, onShow);
  revealObserver.observe(element);
  revealObserved += 1;
  return () => {
    revealCallbacks.delete(element);
    revealObserver?.unobserve(element);
    revealObserved -= 1;
    if (revealObserved <= 0) {
      revealObserver?.disconnect();
      revealObserver = null;
      revealObserved = 0;
    }
  };
}

type Star = { x: number; y: number; r: number; base: number; speed: number; phase: number };
type Meteor = { x: number; y: number; life: number };

export function Starfield({ className }: { className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    const still = reducedMotion();
    let stars: Star[] = [];
    let meteor: Meteor | null = null;
    let frame = 0;
    let pointerX = 0;
    let pointerY = 0;
    let width = -1;
    let height = -1;
    let visible = true;

    const active = () => visible && !document.hidden && !still;

    const stopLoop = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };

    const draw = (time: number) => {
      frame = 0;
      if (!still && (!visible || document.hidden)) return;
      context.clearRect(0, 0, width, height);
      const shiftX = (pointerX - 0.5) * 14;
      const shiftY = (pointerY - 0.5) * 10;
      for (const star of stars) {
        const twinkle = still ? 1 : 0.6 + 0.4 * Math.sin(time * star.speed + star.phase);
        const depth = star.r / 1.5;
        context.globalAlpha = star.base * twinkle;
        context.fillStyle = star.r > 1.2 ? "#ffe6a3" : "#d8f6ff";
        context.beginPath();
        context.arc(star.x + shiftX * depth, star.y + shiftY * depth, star.r, 0, Math.PI * 2);
        context.fill();
      }
      if (!still) {
        if (!meteor && Math.random() < 0.004) {
          meteor = {
            x: Math.random() * width * 0.7 + width * 0.2,
            y: Math.random() * height * 0.3,
            life: 1,
          };
        }
        if (meteor) {
          const length = 120;
          const gradient = context.createLinearGradient(
            meteor.x,
            meteor.y,
            meteor.x + length,
            meteor.y - length * 0.45,
          );
          gradient.addColorStop(0, "rgba(255,255,255,0.9)");
          gradient.addColorStop(1, "rgba(61,224,245,0)");
          context.globalAlpha = meteor.life;
          context.strokeStyle = gradient;
          context.lineWidth = 1.4;
          context.beginPath();
          context.moveTo(meteor.x, meteor.y);
          context.lineTo(meteor.x + length, meteor.y - length * 0.45);
          context.stroke();
          meteor.x -= 9;
          meteor.y += 4;
          meteor.life -= 0.02;
          if (meteor.life <= 0) meteor = null;
        }
        if (active()) frame = requestAnimationFrame(draw);
      }
      context.globalAlpha = 1;
    };

    const startLoop = () => {
      if (!frame && active()) {
        frame = requestAnimationFrame(draw);
      }
    };

    const resize = () => {
      const nextWidth = element.clientWidth;
      const nextHeight = element.clientHeight;
      if (nextWidth === width && nextHeight === height) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = nextWidth;
      height = nextHeight;
      element.width = width * ratio;
      element.height = height * ratio;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const count = Math.round((width * height) / 3200);
      stars = Array.from({ length: count }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        r: Math.random() * 1.3 + 0.2,
        base: Math.random() * 0.6 + 0.2,
        speed: Math.random() * 0.002 + 0.0005,
        phase: Math.random() * Math.PI * 2,
      }));
      if (still) draw(0);
    };

    const onPointer = (event: globalThis.PointerEvent) => {
      if (!visible || document.hidden) return;
      pointerX = event.clientX / window.innerWidth;
      pointerY = event.clientY / window.innerHeight;
      if (still) draw(0);
    };

    const onVisibility = () => {
      if (document.hidden) stopLoop();
      else startLoop();
    };

    resize();
    if (!still) startLoop();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(element);
    } else {
      window.addEventListener("resize", resize);
    }

    let intersectionObserver: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      intersectionObserver = new IntersectionObserver(([entry]) => {
        visible = Boolean(entry?.isIntersecting);
        if (visible) startLoop();
        else stopLoop();
      });
      intersectionObserver.observe(element);
    }

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pointermove", onPointer, { passive: true });
    return () => {
      stopLoop();
      resizeObserver?.disconnect();
      if (!resizeObserver) window.removeEventListener("resize", resize);
      intersectionObserver?.disconnect();
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pointermove", onPointer);
    };
  }, []);

  return <canvas ref={canvas} aria-hidden className={cn("pointer-events-none", className)} />;
}

export function Reveal({
  children,
  delay = 0,
  className,
  as: Tag = "div",
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
  as?: "div" | "li" | "section";
}) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    return observeReveal(element, () => {
      element.dataset.reveal = "shown";
    });
  }, []);
  return (
    <Tag
      ref={ref as never}
      data-reveal=""
      style={{ "--delay": `${delay}ms` } as CSSProperties}
      className={className}
    >
      {children}
    </Tag>
  );
}

export function SpotlightGroup({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const pointer = useRef({ x: 0, y: 0 });

  useEffect(() => {
    return () => {
      if (frame.current) cancelAnimationFrame(frame.current);
    };
  }, []);

  function move(event: PointerEvent<HTMLDivElement>) {
    pointer.current.x = event.clientX;
    pointer.current.y = event.clientY;
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const root = ref.current;
      if (!root) return;
      const cards = root.querySelectorAll<HTMLElement>("[data-spotlight]");
      const boxes = Array.from(cards, (card) => ({ card, box: card.getBoundingClientRect() }));
      const { x, y } = pointer.current;
      for (const { card, box } of boxes) {
        card.style.setProperty("--x", `${x - box.left}px`);
        card.style.setProperty("--y", `${y - box.top}px`);
      }
    });
  }

  return (
    <div ref={ref} onPointerMove={move} className={className}>
      {children}
    </div>
  );
}

export function Tilt({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const frame = useRef(0);
  const pointer = useRef({ x: 0, y: 0 });

  useEffect(() => {
    return () => {
      if (frame.current) cancelAnimationFrame(frame.current);
    };
  }, []);

  function move(event: PointerEvent<HTMLDivElement>) {
    const element = ref.current;
    if (!element || event.pointerType !== "mouse" || reducedMotion()) return;
    pointer.current.x = event.clientX;
    pointer.current.y = event.clientY;
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const node = ref.current;
      if (!node) return;
      const box = node.getBoundingClientRect();
      const x = (pointer.current.x - box.left) / box.width - 0.5;
      const y = (pointer.current.y - box.top) / box.height - 0.5;
      node.style.transform = `perspective(1200px) rotateY(${x * 6}deg) rotateX(${-y * 6}deg)`;
    });
  }
  function leave() {
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    }
    if (ref.current) ref.current.style.transform = "";
  }
  return (
    <div
      ref={ref}
      onPointerMove={move}
      onPointerLeave={leave}
      className={cn("transition-transform duration-300 ease-out will-change-transform", className)}
    >
      {children}
    </div>
  );
}

export function RotatingWords({
  words,
  className,
  boxClassName,
}: {
  words: string[];
  className?: string;
  boxClassName?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [index, setIndex] = useState(0);
  useEffect(() => {
    if (reducedMotion()) return;
    let visible = true;
    let timer: ReturnType<typeof setInterval> | undefined;

    const sync = () => {
      const active = visible && !document.hidden;
      if (active && !timer) {
        timer = setInterval(() => setIndex((value) => (value + 1) % words.length), 2600);
      } else if (!active && timer) {
        clearInterval(timer);
        timer = undefined;
      }
    };

    let observer: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined" && ref.current) {
      observer = new IntersectionObserver(([entry]) => {
        visible = Boolean(entry?.isIntersecting);
        sync();
      });
      observer.observe(ref.current);
    }

    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      if (timer) clearInterval(timer);
      observer?.disconnect();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [words.length]);
  return (
    <span ref={ref} className={cn("relative inline-block", boxClassName)}>
      <span className="sr-only">{words.join(", ")}</span>
      <span key={index} aria-hidden className={cn("inline-block animate-word", className)}>
        {words[index]}
      </span>
    </span>
  );
}

export function StickyNav({ children }: { children: ReactNode }) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return (
    <div
      className={cn(
        "fixed inset-x-0 top-0 z-40 transition-[background-color,border-color,backdrop-filter] duration-300",
        scrolled
          ? "border-b border-white/10 bg-night/70 backdrop-blur-xl"
          : "border-b border-transparent",
      )}
    >
      {children}
    </div>
  );
}
