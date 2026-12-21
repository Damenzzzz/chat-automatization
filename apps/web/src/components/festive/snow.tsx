"use client";

import { useEffect, useRef } from "react";

import { cn } from "@/lib/utils";

type Flake = { x: number; y: number; r: number; speed: number; phase: number; push: number };

const FRAME = 1000 / 30;
const REACH = 90;

/** Лёгкий снег: 30 кадров в секунду, стоит в скрытой вкладке и вне экрана, расступается у курсора. */
export function Snow({ className, density = 1 }: { className?: string; density?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const element = canvas.current;
    const context = element?.getContext("2d");
    if (!element || !context) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    let flakes: Flake[] = [];
    let width = 0;
    let height = 0;
    let frame = 0;
    let last = 0;
    let visible = true;
    let pointer: { x: number; y: number } | null = null;

    const make = (y: number): Flake => ({
      x: Math.random() * width,
      y,
      r: 0.8 + Math.random() * 1.8,
      speed: 0.5 + Math.random() * 0.9,
      phase: Math.random() * Math.PI * 2,
      push: 0,
    });

    const draw = (time: number) => {
      frame = requestAnimationFrame(draw);
      if (time - last < FRAME) return;
      last = time;
      context.clearRect(0, 0, width, height);
      context.fillStyle = "#ffffff";
      for (const flake of flakes) {
        if (pointer) {
          const dx = flake.x - pointer.x;
          const distance = Math.hypot(dx, flake.y - pointer.y);
          if (distance < REACH) flake.push += (Math.sign(dx) || 1) * (1 - distance / REACH) * 0.9;
        }
        flake.push *= 0.93;
        flake.y += flake.speed * flake.r * 0.8;
        flake.x += Math.sin(time * 0.0006 + flake.phase) * 0.35 + flake.push;
        if (flake.y > height + 4) Object.assign(flake, make(-4));
        if (flake.x < -4) flake.x = width + 4;
        else if (flake.x > width + 4) flake.x = -4;
        context.globalAlpha = 0.25 + flake.r * 0.22;
        context.beginPath();
        context.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
        context.fill();
      }
    };

    const sync = () => {
      const run = visible && !document.hidden && width > 0;
      if (run && !frame) frame = requestAnimationFrame(draw);
      else if (!run && frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
    };

    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      width = element.clientWidth;
      height = element.clientHeight;
      element.width = width * ratio;
      element.height = height * ratio;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      const amount = Math.min(140, Math.round((width * height * density) / 9000));
      flakes = Array.from({ length: amount }, () => make(Math.random() * height));
      sync();
    };

    const move = (event: PointerEvent) => {
      const box = element.getBoundingClientRect();
      pointer = { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const leave = () => {
      pointer = null;
    };

    const sizes = new ResizeObserver(resize);
    sizes.observe(element);
    const sight = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      sync();
    });
    sight.observe(element);
    window.addEventListener("pointermove", move, { passive: true });
    document.documentElement.addEventListener("pointerleave", leave);
    document.addEventListener("visibilitychange", sync);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      sizes.disconnect();
      sight.disconnect();
      window.removeEventListener("pointermove", move);
      document.documentElement.removeEventListener("pointerleave", leave);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [density]);

  return (
    <canvas
      ref={canvas}
      aria-hidden
      className={cn("pointer-events-none absolute inset-0 size-full", className)}
    />
  );
}
