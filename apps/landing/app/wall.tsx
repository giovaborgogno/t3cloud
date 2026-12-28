"use client";

import { type CSSProperties, useEffect, useRef } from "react";
import { CHEVRON, Cloud, COLORS, PUFFS } from "./cloud";
import { still } from "./live";

const FIRST = "delete half the code";
const TODO = [
  "fix every flaky test", "stop the log spam", "make it 10x faster", "upgrade to next 17", "why is the build red", "find every N+1",
  "split the god file", "kill the last any", "speed up cold start", "port it to bun", "test the checkout", "remove moment.js",
  "shrink the bundle", "fix the memory leak", "cache the dashboard", "review my own PR", "CI under 1 minute", "clean up the types",
  "fix dark mode", "rename it everywhere", "add the empty states", "fix the race condition", "speed up the tests", "drop the old API",
];
const [WIDE, TALL, GAP, COLUMNS] = [366, 252, 18, 7];
const BUSY = [COLORS.sky, COLORS.pink, COLORS.orange, COLORS.yellow];
const noise = (n: number) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clock = (s: number) => `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;

function shapes() {
  const body = new Path2D();
  for (const [x, y, r] of PUFFS) { body.moveTo(x + r, y); body.arc(x, y, r, 0, Math.PI * 2); }
  body.rect(236, 400, 529, 319);
  const chevron = new Path2D(`M${CHEVRON.split(" ").join("L")}Z`);
  const happy = new Path2D();
  for (const x of [340, 668]) happy.addPath(chevron, new DOMMatrix().translate(x, 425).rotate(-90).scale(0.72).translate(-400, -417));
  return { body, chevron, happy };
}

export function Wall() {
  const root = useRef<HTMLElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const count = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext("2d")!;
    const { body, chevron, happy } = shapes();
    const family = getComputedStyle(el).fontFamily;
    const cat = new Image();
    cat.src = "/cat.png";
    let [w, h, dpr, frame, live] = [0, 0, 1, 0, false];

    const text = (words: string, x: number, y: number, size: number, weight: number, align: CanvasTextAlign = "left") => {
      ctx.font = `${weight} ${size}px ${family}`;
      ctx.letterSpacing = `${-0.035 * size}px`;
      ctx.textAlign = align;
      ctx.fillText(words, x, y);
    };
    const cloud = (x: number, y: number, width: number, fill: string, eyes: string, glad: boolean, caret: boolean) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(width / 991, width / 991);
      ctx.fillStyle = fill;
      ctx.fill(body);
      ctx.fillStyle = eyes;
      ctx.fill(glad ? happy : chevron);
      if (!glad && caret) ctx.fillRect(563, 514, 225, 102);
      ctx.restore();
    };
    const bay = (i: number, first: boolean, f: number, p: number) => {
      const long = 84 + Math.floor(noise(i) * 66);
      const t = f + Math.floor(noise(i + 40) * long * 0.9);
      const run = Math.floor(t / long);
      const u = first ? (p < 0.16 ? Math.min(62, 14 + f * 0.6 % 50) : long - 10) : t % long;
      const done = u > long - 24;
      const fill = done ? COLORS.green : first ? COLORS.sky : BUSY[(i * 3 + Math.floor(i / 5) + run) % 4]!;
      const ink = fill === COLORS.yellow ? COLORS.ink : COLORS.white;
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.roundRect(0, 0, WIDE, TALL, 34);
      ctx.fill();
      cloud(24, 22, 66, ink, fill, done, t % 18 < 11);
      ctx.fillStyle = ink;
      text(done ? "PR opened" : clock(40 + Math.floor(noise(i + run) * 1500) + Math.floor(u / 3)), WIDE - 24, 56, 25, 600, "right");
      text(first ? FIRST : TODO[(i * 5 + run * 7) % TODO.length]!, 24, 126, 33, 680);
      if (done) {
        ctx.strokeStyle = COLORS.white;
        ctx.lineWidth = 11;
        ctx.lineCap = ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(38, 190);
        ctx.lineTo(55, 207);
        ctx.lineTo(88, 173);
        ctx.stroke();
        return;
      }
      const line = Math.floor(u / 9);
      for (let k = Math.max(0, line - 3); k <= line; k++) {
        const full = 90 + noise(i * 31 + k + run * 9) * 215;
        ctx.globalAlpha = 0.35 + 0.5 * noise(k * 3 + i);
        ctx.beginPath();
        ctx.roundRect(24 + (noise(k + i) > 0.6 ? 24 : 0), 152 + (k - Math.max(0, line - 3)) * 21, k === line ? (full * (u % 9)) / 9 : full, 11, 6);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    };
    const draw = () => {
      const box = root.current!.getBoundingClientRect();
      const p = clamp(-box.top / Math.max(1, box.height - h));
      const f = still() ? 186 : (performance.now() / 1000) * 34;
      const rows = w < h ? 12 : 6;
      const nap = rows / 2 - 1;
      const near = Math.min((w * 0.86) / WIDE, (h * 0.66) / TALL);
      const far = Math.max(w / 2150, h / (rows * (TALL + GAP) * 0.75));
      const k = smooth((p - 0.08) / 0.62);
      const zoom = Math.exp(mix(Math.log(near), Math.log(far), k));
      const x = mix(2.5, 3.5, k) * (WIDE + GAP) - GAP / 2;
      const y = mix(nap - 0.5, nap + 1, k) * (TALL + GAP) - GAP / 2;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = COLORS.ink;
      ctx.fillRect(0, 0, w, h);
      ctx.translate(w / 2, h / 2);
      ctx.scale(zoom, zoom);
      ctx.translate(-x, -y);
      for (let i = 0; i < COLUMNS * rows; i++) {
        const [column, row] = [i % COLUMNS, Math.floor(i / COLUMNS)];
        if (column === 3 && (row === nap || row === nap + 1)) continue;
        const [left, top] = [column * (WIDE + GAP), row * (TALL + GAP)];
        if ((left + WIDE - x) * zoom < -w / 2 || (left - x) * zoom > w / 2 || (top + TALL - y) * zoom < -h / 2 || (top - y) * zoom > h / 2) continue;
        ctx.save();
        ctx.translate(left, top);
        bay(i, column === 2 && row === nap - 1, f, p);
        ctx.restore();
      }
      ctx.translate(3 * (WIDE + GAP), nap * (TALL + GAP));
      ctx.fillStyle = COLORS.white;
      ctx.beginPath();
      ctx.roundRect(0, 0, WIDE, TALL * 2 + GAP, 34);
      ctx.fill();
      ctx.imageSmoothingEnabled = false;
      if (cat.complete && cat.naturalWidth) ctx.drawImage(cat, 22, 232, 322, 124);
      ctx.fillStyle = COLORS.ink;
      ctx.beginPath();
      ctx.roundRect(18, 350, 330, 24, [5, 5, 14, 14]);
      ctx.fill();
      for (let n = 0; n < 3; n++) text("z", 150 + n * 40, 200 - n * 34 - Math.sin(f / 9 + n) * 7, 34 + n * 18, 650);
      text("you", WIDE / 2, 456, 44, 650, "center");
      count.current!.textContent = `${Math.round(7 + 35 * smooth((p - 0.38) / 0.5))} PRs`;
      root.current!.dataset.counting = String(p > 0.34);
      if (live) frame = requestAnimationFrame(draw);
    };
    const fit = () => {
      dpr = Math.min(2, devicePixelRatio);
      w = el.clientWidth;
      h = el.clientHeight;
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
      if (!live) draw();
    };
    const size = new ResizeObserver(fit);
    const watch = new IntersectionObserver(([entry]) => {
      live = entry!.isIntersecting;
      cancelAnimationFrame(frame);
      if (live) frame = requestAnimationFrame(draw);
    });
    size.observe(el);
    watch.observe(root.current!);
    return () => { live = false; cancelAnimationFrame(frame); size.disconnect(); watch.disconnect(); };
  }, []);

  return (
    <section ref={root} className="wall" data-scene data-bg={COLORS.ink} data-ink={COLORS.white} style={{ "--bg": COLORS.ink, "--ink": COLORS.white } as CSSProperties}>
      <h2 className="sr">Your agents open pull requests while you sleep</h2>
      <div>
        <canvas ref={canvas} aria-hidden="true" />
        <p className="count" aria-hidden="true"><Cloud fill={COLORS.green} eyes={COLORS.white} mood="happy" /><span ref={count}>42 PRs</span></p>
      </div>
    </section>
  );
}
