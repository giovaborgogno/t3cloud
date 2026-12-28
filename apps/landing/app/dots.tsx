"use client";

import { useEffect, useRef } from "react";
import { CHEVRON, COLORS, PUFFS } from "./cloud";
import { still } from "./live";

const WAVES = [COLORS.pink, COLORS.yellow, COLORS.green, COLORS.orange, COLORS.sky];
const POINTS = CHEVRON.split(" ").map((pair) => pair.split(",").map(Number) as [number, number]);
const inCloud = (x: number, y: number) => PUFFS.some(([a, b, r]) => Math.hypot(x - a, y - b) < r) || (x > 236 && x < 765 && y > 400 && y < 719);
const inChevron = (x: number, y: number) => {
  let inside = false;
  for (let i = 0, j = POINTS.length - 1; i < POINTS.length; j = i++) {
    const [[ax, ay], [bx, by]] = [POINTS[i]!, POINTS[j]!];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
};

export function Dots() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext("2d")!;
    const rings: { x: number; y: number; at: number; color: string }[] = [];
    let [w, h, dpr, frame, live] = [0, 0, 1, 0, false];
    const draw = () => {
      const now = performance.now() / 1000;
      const cell = Math.max(13, Math.min(30, w / 62));
      const across = Math.min(w * 0.7, h * 0.78);
      const [cx, cy] = [w / 2, h / 2];
      const caret = still() || now % 1 < 0.6;
      while (rings[0] && now - rings[0].at > 2.4) rings.shift();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = COLORS.white;
      ctx.fillRect(0, 0, w, h);
      for (let y = (h % cell) / 2; y < h; y += cell) for (let x = (w % cell) / 2; x < w; x += cell) {
        const [lx, ly] = [((x - cx) / across) * 991 + 495, ((y - cy) / across) * 991 + 360];
        const body = inCloud(lx, ly);
        const face = body && (inChevron(lx, ly) || (caret && lx > 563 && lx < 788 && ly > 505 && ly < 616));
        let color = body ? COLORS.ink : "#e4e6ee";
        let size = body ? 0.9 + 0.08 * Math.sin((x + y) / 70 - now * 4) : 0.3;
        if (face) continue;
        if (!body) {
          const t = still() ? -1 : (now * 330 - Math.hypot(x - cx, y - cy) + across * 0.5) / 170;
          const u = ((t % 1) + 1) % 1;
          const swell = Math.sin(Math.PI * Math.min(1, u * 1.25));
          if (t > 0 && Math.floor(t) % 3 === 0 && swell > 0.15) { color = WAVES[Math.floor(t / 3) % WAVES.length]!; size = 0.3 + 0.66 * swell; }
        }
        for (const ring of rings) {
          const off = Math.abs(Math.hypot(x - ring.x, y - ring.y) - (now - ring.at) * 620);
          if (off < 70) { color = ring.color; size = Math.max(size, 0.96 - off / 110); }
        }
        const side = cell * size;
        ctx.fillStyle = color;
        ctx.fillRect(x - side / 2, y - side / 2, side, side);
      }
      if (live) frame = requestAnimationFrame(draw);
    };
    const press = (event: PointerEvent) => {
      const box = el.getBoundingClientRect();
      rings.push({ x: event.clientX - box.left, y: event.clientY - box.top, at: performance.now() / 1000, color: WAVES[rings.length % WAVES.length]! });
    };
    const size = new ResizeObserver(() => {
      dpr = Math.min(2, devicePixelRatio);
      w = el.clientWidth;
      h = el.clientHeight;
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
      if (!live) draw();
    });
    const watch = new IntersectionObserver(([entry]) => {
      live = entry!.isIntersecting && !still();
      cancelAnimationFrame(frame);
      if (live) frame = requestAnimationFrame(draw);
    });
    size.observe(el);
    watch.observe(el);
    el.addEventListener("pointerdown", press);
    return () => { live = false; cancelAnimationFrame(frame); size.disconnect(); watch.disconnect(); el.removeEventListener("pointerdown", press); };
  }, []);
  return <canvas ref={canvas} aria-hidden="true" />;
}
