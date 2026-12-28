"use client";

import { useEffect, useState, type RefObject } from "react";
import { COLORS } from "./cloud";

export const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

export function useSeen(ref: RefObject<Element | null>, threshold = 0.35) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const watch = new IntersectionObserver(([entry]) => setSeen(entry!.isIntersecting), { threshold });
    watch.observe(ref.current!);
    return () => watch.disconnect();
  }, [ref, threshold]);
  return seen;
}

function aim(x: number, y: number) {
  for (const svg of document.querySelectorAll<SVGElement>(".looks")) {
    const box = svg.getBoundingClientRect();
    if (box.bottom < 0 || box.top > innerHeight) continue;
    const dx = x - box.left - box.width / 2;
    const dy = y - box.top - box.height / 2;
    const far = Math.hypot(dx, dy) || 1;
    const reach = Math.min(1, far / 260);
    svg.style.setProperty("--gx", ((dx / far) * reach * 62).toFixed(1));
    svg.style.setProperty("--gy", ((dy / far) * reach * 48).toFixed(1));
  }
}

function tone() {
  const nav = document.querySelector<HTMLElement>(".top");
  const under = [...document.querySelectorAll<HTMLElement>("[data-scene]")].find((el) => {
    const box = el.getBoundingClientRect();
    return box.top <= 36 && box.bottom > 36;
  });
  if (!nav || !under) return;
  nav.style.setProperty("--bg", under.dataset.bg!);
  nav.style.setProperty("--ink", under.dataset.ink!);
  nav.style.setProperty("--on", under.dataset.ink === COLORS.white ? COLORS.ink : COLORS.white);
}

export function Live() {
  useEffect(() => {
    let moved = 0;
    let frame = 0;
    const move = (event: PointerEvent) => {
      moved = performance.now();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => aim(event.clientX, event.clientY));
    };
    const wander = setInterval(() => {
      if (!document.hidden && !still() && performance.now() - moved > 2400) aim(Math.random() * innerWidth, Math.random() * innerHeight);
    }, 1700);
    const reveal = new IntersectionObserver((entries) => {
      for (const entry of entries) if (entry.isIntersecting) (entry.target as HTMLElement).dataset.seen = "";
    }, { threshold: 0.3 });
    document.querySelectorAll("[data-scene]").forEach((el) => reveal.observe(el));
    addEventListener("pointermove", move, { passive: true });
    addEventListener("scroll", tone, { passive: true });
    addEventListener("tone", tone);
    tone();
    return () => {
      clearInterval(wander);
      cancelAnimationFrame(frame);
      reveal.disconnect();
      removeEventListener("pointermove", move);
      removeEventListener("scroll", tone);
      removeEventListener("tone", tone);
    };
  }, []);
  return null;
}
