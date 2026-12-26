const SHEET = { width: 264, height: 184, columns: 8, x: 136, y: 176 };
const LIDS: [number, number, number][] = [
  [183, 167, 357], [186, 166, 358], [189, 166, 358], [193, 165, 359], [198, 164, 361], [204, 163, 362], [211, 162, 364],
  [219, 160, 366], [228, 159, 368], [238, 157, 371], [249, 155, 373], [261, 153, 376], [274, 150, 380], [288, 148, 383],
];
const FRAME = { camera: 0, left: 1, right: 2, down: 3, blink: 4, squint: 5, paws: 6, base: 7, lid: 8, settle: 24, sleep: 49, ear: 53, eye: 54 };
const NIGHT_SKY = stops([[0, "050918"], [200, "080e22"], [245, "0a1229"], [327, "14254d"], [385, "344780"], [429, "7a67a1"], [467, "e28d9a"], [700, "38335b"]]);
const DAWN_SKY = stops([[0, "232d66"], [200, "39407f"], [300, "6a5b9f"], [380, "b678a6"], [440, "f3a28f"], [480, "ffc791"], [700, "e58f86"]]);
const DAY_SKY = stops([[0, "a9d3ff"], [180, "c9e4ff"], [245, "d9edff"], [335, "c4defc"], [395, "ebdcf4"], [445, "ffcea9"], [700, "ffb69f"]]);
const THEMES = [
  ["#a4defc", "#75aeff", "#e2cdff"], ["#a0ffe1", "#4ae1cd", "#86c4ff"], ["#ffdf98", "#ff8b73", "#ffb6af"],
  ["#ffd0f2", "#f28fd0", "#b9b4ff"], ["#d6f7a0", "#8fdc6c", "#8be0ff"],
];
const SCREENS = [[20, 16], [29, 16]];
const ASSETS = [
  "cat", "crt", "screen", "moon", "floppy", "phone-off", "phone-done",
  ...["city", "high", "table", "mug", "plant", "puffs", "bank0", "bank1", "bank2", "bank3"].flatMap((name) => [`${name}-night`, `${name}-day`]),
];

const SEEDS = [
  "Make search 100x faster", "Get CI under 60 seconds", "Migrate the app to Rust", "Eliminate flaky tests", "Cut memory usage by 90%",
];
const PROMPTS = [
  "Fix the flaky login test", "Why is CI taking 40 minutes?", "Add dark mode to the docs", "Find the memory leak",
  "Review my last commit", "Make the tests pass on Windows", "Remove the other date library", "Who's using port 3000?",
];
const MOST = 20;
const PINNED: Act[] = ["play", "setup", "sleep"];

export type Agent = "claude" | "codex";
export type Act = "intro" | "play" | "setup" | "sleep" | "bring" | "morning" | "install";
export type Status = { act: Act; threads: number; asleep: number; closed: boolean; day: boolean };
type Computer = { title: string; agent: Agent; born: number | null; woken: number; theme: number; side: 0 | 1; seed: number; x: number; y: number; row: number; mini: boolean; asleep: boolean; label: HTMLElement | null; hit: HTMLButtonElement | null };
type Slot = { x: number; row: number; mini: boolean };

function channels(hex: string) {
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}
function stops(list: [number, string][]) {
  const rows: [number, number, number][] = [];
  for (let i = 0; i < list.length - 1; i++) {
    const [from, a] = list[i]!;
    const [to, b] = list[i + 1]!;
    const start = channels(a);
    const end = channels(b);
    for (let y = from; y < to; y++) rows.push(start.map((v, k) => v + ((end[k]! - v) * (y - from)) / (to - from)) as [number, number, number]);
  }
  return rows;
}
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const span = (x: number, a: number, b: number) => clamp((x - a) / (b - a));
const ease = (x: number) => { const v = clamp(x); return v * v * (3 - 2 * v); };
const glide = (x: number) => { const v = clamp(x); return v ** 3 * (v * (6 * v - 15) + 10); };
const back = (x: number) => { const v = clamp(x); return 1 + 2.2 * (v - 1) ** 3 + 1.2 * (v - 1) ** 2; };
const noise = (n: number) => { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); };

function daylight(sleep: number) {
  const u = span(sleep, 0.05, 0.66);
  return u < 0.5 ? ease(u * 2) * 0.5 : 0.5 + 0.5 * glide((u - 0.5) / 0.32);
}

export class World {
  private ctx: CanvasRenderingContext2D;
  private images = new Map<string, HTMLImageElement | HTMLCanvasElement>();
  private strip = document.createElement("canvas");
  private width = 640;
  private height = 400;
  private pixel = 2;
  private frame = 0;
  private started = 0;
  private scroll = 0;
  private pointer = { x: 0.5, y: 0.4, moved: -9 };
  private computers: Computer[] = [];
  private acts = new Map<Act, HTMLElement>();
  private cues: { el: HTMLElement; act: Act; from: number; to: number }[] = [];
  private stars = Array.from({ length: 260 }, (_, i) => [noise(i), noise(i + 500), noise(i + 900) ** 3] as const);
  private poked = -9;
  private last = "";
  private reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  private stopped = false;
  private loaded = false;
  private dirty = true;
  private drawn = -9;
  private view = 1;
  private living = SEEDS.length;
  private sent = SEEDS.length;
  private spacing = 60;
  private desktop = 0;
  private disk = 0;
  private observer: ResizeObserver;
  private typed: HTMLElement | null;
  private composer: HTMLElement | null;

  constructor(private canvas: HTMLCanvasElement, private layer: HTMLElement, private root: HTMLElement, private report: (status: Status) => void) {
    this.ctx = canvas.getContext("2d", { alpha: false })!;
    root.querySelectorAll<HTMLElement>("[data-act]").forEach((el) => this.acts.set(el.dataset.act as Act, el));
    root.querySelectorAll<HTMLElement>("[data-cue]").forEach((el) => {
      const [from = 0, to = 1] = el.dataset.cue!.split(" ").map(Number);
      this.cues.push({ el, act: el.closest<HTMLElement>("[data-act]")!.dataset.act as Act, from, to });
    });
    this.typed = root.querySelector("[data-typed]");
    this.composer = root.querySelector("[data-composer]");
    this.scroll = scrollY;
    this.observer = new ResizeObserver(() => { this.dirty = true; this.wake(); });
    this.observer.observe(document.documentElement);
    root.querySelectorAll<HTMLElement>(".stage > .cue").forEach((el) => this.observer.observe(el));
    addEventListener("pointermove", this.move, { passive: true });
    addEventListener("scroll", this.wake, { passive: true });
    this.wake();
    void this.load();
  }

  private async load() {
    const blank = document.createElement("canvas");
    blank.width = blank.height = 1;
    await Promise.all(ASSETS.map(async (name) => {
      const image = new Image();
      image.src = `/scene/${name}.png`;
      this.images.set(name, await image.decode().then(() => image, () => blank));
    }));
    if (this.stopped) return;
    this.started = performance.now() / 1000;
    this.loaded = true;
    this.drawn = -9;
    this.canvas.dataset.ready = "";
    this.wake();
  }

  destroy() {
    this.stopped = true;
    cancelAnimationFrame(this.frame);
    this.observer.disconnect();
    removeEventListener("pointermove", this.move);
    removeEventListener("scroll", this.wake);
    this.layer.replaceChildren();
  }

  private move = (event: PointerEvent) => {
    this.pointer = { x: event.clientX / innerWidth, y: event.clientY / innerHeight, moved: performance.now() / 1000 };
    const sky = this.acts.get("bring")!;
    sky.style.setProperty("--mx", (this.pointer.x - 0.5).toFixed(3));
    sky.style.setProperty("--my", (this.pointer.y - 0.5).toFixed(3));
  };

  private bottom(act: Act) {
    const el = this.acts.get(act)!.querySelector<HTMLElement>(".hero, .line")!;
    return (el.offsetTop + el.offsetHeight) / this.pixel;
  }

  private resize() {
    this.dirty = false;
    this.view = this.root.querySelector<HTMLElement>(".stage")!.offsetHeight;
    const ratio = Math.min(3, devicePixelRatio || 1);
    const viewport = { width: this.canvas.clientWidth, height: this.canvas.clientHeight };
    const device = { width: viewport.width * ratio, height: viewport.height * ratio };
    const narrow = viewport.width < 700;
    const step = narrow ? Math.max(1, Math.round(device.width / 292)) : Math.max(1, Math.floor(2 * Math.min(device.width / (viewport.width < viewport.height ? 480 : 640), device.height / 430)) / 2);
    this.pixel = step / ratio;
    this.width = Math.ceil(device.width / step);
    this.height = Math.ceil(device.height / step);
    this.canvas.width = this.width;
    this.canvas.height = this.height;
    this.strip.width = 1;
    this.strip.height = this.height;
    const seen = this.view / this.pixel;
    this.desktop = Math.round(Math.max(seen - 360 + (narrow ? -34 : 20), Math.min(this.bottom("intro") + 8 - 137, seen - 312)));
    this.disk = Math.round(Math.max(seen * (narrow ? 0.45 : 0.475), this.bottom("setup") + 50));
    this.spacing = narrow ? Math.round(Math.max(60, Math.min(92, this.rowY(0) - 157 - this.bottom("play")))) : 60;
    const desk = { x: Math.round(this.width / 2 - this.focus(false)), y: this.desktop };
    const measures = { px: this.pixel, "cat-x": (desk.x + 150) * this.pixel, "cat-y": (desk.y + 116) * this.pixel, "phone-x": (desk.x + 442) * this.pixel, "phone-y": (desk.y + 212) * this.pixel, "disk-y": this.disk * this.pixel };
    Object.entries(measures).forEach(([name, value]) => this.root.style.setProperty(`--${name}`, `${value}px`));
    const columns = Math.max(1, Math.min(3, Math.floor((this.width - 180) / 220))) * 2 + 1;
    const gap = Math.min(136, (this.width - 88) / (columns - 1));
    const slots: Slot[] = [0, 1].flatMap((row) => {
      const count = row % 2 ? columns - 1 : columns;
      return Array.from({ length: count }, (_, i) => ({ x: (i - (count - 1) / 2) * gap, row, mini: false })).sort((a, b) => Math.abs(a.x) - Math.abs(b.x));
    });
    const far = Math.floor(this.width / 46);
    const minis = (narrow ? [2] : [2, 3]).flatMap((row) => Array.from({ length: far }, (_, i) => ({ x: Math.round((i + (row - 2) / 2) * 46 - this.width / 2 + 24), row, mini: true })))
      .filter((slot) => slot.row === 2 || Math.abs(slot.x) > this.width * 0.27)
      .sort((a, b) => noise(a.x + a.row * 31) - noise(b.x + b.row * 31));
    slots.push(...minis);
    slots.length = Math.min(MOST, slots.length);
    this.populate(slots);
  }

  private populate(slots: Slot[]) {
    const before = this.computers;
    this.layer.replaceChildren();
    this.computers = slots.map((slot, i) => {
      const agent = i % 2 ? "codex" : "claude";
      const title = SEEDS[i] ?? PROMPTS[(i - SEEDS.length) % PROMPTS.length]!;
      const old = before[i];
      const computer: Computer = { ...slot, y: Math.round((noise(slot.x + slot.row * 9) - 0.5) * 12), title, agent, born: old?.born ?? (i < SEEDS.length ? -99 : null), woken: old?.woken ?? -99, theme: i % 5, side: (i % 2) as 0 | 1, seed: i * 77 + 5, asleep: false, label: null, hit: null };
      if (slot.mini) return computer;
      const label = document.createElement("div");
      label.className = "tag";
      label.ariaHidden = "true";
      const icon = document.createElement("i");
      icon.className = agent;
      const name = document.createElement("span");
      name.textContent = title;
      const size = document.createElement("small");
      size.textContent = "4 vCPU · 16 GB";
      label.append(icon, name, size);
      const hit = document.createElement("button");
      hit.type = "button";
      hit.className = "hit";
      hit.ariaLabel = `Wake ${title}`;
      hit.addEventListener("click", () => { computer.woken = performance.now() / 1000; });
      this.layer.append(label, hit);
      return Object.assign(computer, { label, hit });
    });
  }

  poke() { this.poked = performance.now() / 1000; }

  private progress(act: Act) {
    const el = this.acts.get(act)!;
    return clamp((this.scroll - el.offsetTop) / Math.max(1, el.offsetHeight - this.view));
  }

  private arrival(act: Act) {
    return clamp((this.scroll - this.acts.get(act)!.offsetTop + this.view) / this.view);
  }

  private draw(name: string, x: number, y: number, alpha = 1) {
    if (alpha <= 0) return;
    this.ctx.globalAlpha = alpha;
    this.ctx.drawImage(this.images.get(name)!, Math.round(x), Math.round(y));
    this.ctx.globalAlpha = 1;
  }

  private both(name: string, x: number, y: number, day: number) {
    if (y > this.height || y + this.images.get(`${name}-night`)!.height < 0) return;
    if (day < 1) this.draw(`${name}-night`, x, y);
    this.draw(`${name}-day`, x, y, day);
  }

  private wide(name: string, x: number, y: number, day: number) {
    this.both(name, x, y, day);
    const across = this.images.get(`${name}-day`)!.width;
    for (const edge of [Math.round(x), Math.round(x) + across]) {
      if (edge <= 0 || edge >= this.width) continue;
      this.ctx.save();
      this.ctx.scale(-1, 1);
      this.both(name, edge === Math.round(x) ? -edge : -edge - across, y, day);
      this.ctx.restore();
    }
  }

  private wake = () => {
    if (!this.frame && !this.stopped) this.frame = requestAnimationFrame(this.tick);
  };

  private tick = () => {
    this.frame = 0;
    const now = performance.now() / 1000;
    const resized = this.dirty;
    if (resized) this.resize();
    const target = scrollY;
    const moving = target !== this.scroll;
    this.scroll = this.reduced || Math.abs(target - this.scroll) > this.view * 3 ? target : this.scroll + (target - this.scroll) * 0.16;
    if (Math.abs(target - this.scroll) < 0.4) this.scroll = target;
    this.launch(now);
    this.cue();
    const covered = this.arrival("install") >= 1;
    const lively = moving || resized || now - this.pointer.moved < 0.6 || now - this.poked < 1.4 || this.computers.some(({ born, woken }) => (born !== null && now - born < 1) || now - woken < 1) || now - this.started < 3;
    if (this.loaded && !covered && (lively || (!this.reduced && now - this.drawn > 1 / 16))) {
      this.render(now);
      this.drawn = now;
    }
    this.announce();
    if (!covered || target !== this.scroll) this.wake();
  };

  private threshold(i: number) {
    return i <= 0 ? 0.03 : 0.1 + 0.72 * (i / Math.max(1, this.computers.length - SEEDS.length)) ** 0.62;
  }

  private launch(now: number) {
    const p = this.progress("play");
    const extra = this.computers.length - SEEDS.length;
    let passed = 0;
    while (passed < extra && p >= this.threshold(passed + 1)) passed++;
    this.living = SEEDS.length + passed;
    this.computers.forEach((computer, i) => {
      if (i >= this.living) computer.born = null;
      else computer.born ??= p >= 1 || this.reduced ? -99 : now;
    });
    if (!this.typed || !this.composer) return;
    const next = Math.min(passed, extra - 1);
    const prompt = PROMPTS[next % PROMPTS.length]!;
    const share = passed >= extra ? 0 : span(p, this.threshold(next), this.threshold(next + 1));
    const text = prompt.slice(0, Math.floor(prompt.length * Math.min(1, share * 1.3)));
    if (this.typed.textContent !== text) this.typed.textContent = text;
    this.composer.dataset.agent = (SEEDS.length + next) % 2 ? "codex" : "claude";
    if (this.living > this.sent) this.composer.dataset.sent = String(this.living % 2);
    this.sent = this.living;
  }

  private render(now: number) {
    const time = this.reduced ? 5 : now - this.started;
    const p = { intro: this.progress("intro"), setup: this.progress("setup"), sleep: this.progress("sleep"), morning: this.progress("morning") };
    const rise = glide(span(p.intro, 0.52, 1));
    const lift = 0.13 * ease(span(p.setup, 0, 0.12));
    const bringing = this.acts.get("bring")!;
    const through = clamp((this.scroll - bringing.offsetTop + this.view) / bringing.offsetHeight);
    const last = this.acts.get("morning")!;
    const descent = glide(span(this.scroll, last.offsetTop - this.view * 0.7, last.offsetTop + (last.offsetHeight - this.view) * 0.42));
    const camera = (rise + lift + 1.1 * ease(through * 1.6)) * (1 - descent);
    const day = daylight(p.sleep);
    this.sky(camera, day, time);
    this.clouds(camera, day, time, now, p);
    const near = String(camera < 0.08);
    if (this.canvas.dataset.desk !== near) this.canvas.dataset.desk = near;
    if (camera < 0.75) this.desk(camera, day, time, now, p.intro, p.morning);
    if (p.intro > 0.5 && p.intro < 1) this.sparks(p.intro);
  }

  private spark(intro: number, i: number) {
    return span(intro, 0.52 + i * 0.012, 0.93 + i * 0.014);
  }

  private sparks(intro: number) {
    const { ctx, width } = this;
    this.computers.slice(0, SEEDS.length).forEach((computer, i) => {
      const q = this.spark(intro, i);
      if (q <= 0 || q >= 1) return;
      const e = ease(q);
      const from = { x: width / 2 - 24 + i * 12, y: this.desktop + 292 };
      const to = { x: width / 2 + computer.x, y: this.rowY(computer.row) + computer.y - 46 };
      const x = from.x + (to.x - from.x) * e;
      const y = from.y + (to.y - from.y) * e;
      const [light, mid] = THEMES[computer.theme]! as [string, string];
      const tail = 4 + Math.round(22 * Math.sin(q * Math.PI));
      for (let k = tail; k >= 0; k--) {
        const size = k < 3 ? 6 : k < 9 ? 4 : 2;
        ctx.globalAlpha = 1 - (k / (tail + 1)) * 0.9;
        ctx.fillStyle = k < 2 ? "#ffffff" : k < 7 ? light : mid;
        ctx.fillRect(Math.round(x - size / 2 - (to.x - from.x) * 0.0016 * k), Math.round(y + k * 4), size, k < 3 ? 6 : 4);
      }
    });
    ctx.globalAlpha = 1;
  }

  private announce() {
    const act = [...this.acts.entries()].reverse().find(([name, el]) => this.scroll >= el.offsetTop - this.view * (PINNED.includes(name) ? 0.02 : 0.5))?.[0] ?? "intro";
    const status: Status = { act, threads: this.living, asleep: this.computers.filter((computer) => computer.asleep).length, closed: this.progress("intro") > 0.27, day: daylight(this.progress("sleep")) > 0.65 };
    const key = JSON.stringify(status);
    if (key === this.last) return;
    this.last = key;
    this.report(status);
  }

  private cue() {
    for (const { el, act, from, to } of this.cues) {
      const p = this.progress(act);
      const near = act === "intro" || (PINNED.includes(act) ? this.scroll >= this.acts.get(act)!.offsetTop - 2 : this.arrival(act) > 0.55);
      const on = near && p >= from && (p < to || to >= 1);
      if (on !== (el.dataset.on === "true")) el.dataset.on = String(on);
      el.dataset.past = String(p >= to);
    }
  }

  private sky(camera: number, day: number, time: number) {
    const { ctx, width, height } = this;
    const deskTop = this.desktop;
    const offset = (200 - deskTop) * (1 - Math.min(1, camera)) + (337 - height / 2) * Math.min(1, camera) - Math.max(0, camera - 1) * 90;
    const [a, b, k] = day < 0.5 ? [NIGHT_SKY, DAWN_SKY, day * 2] : [DAWN_SKY, DAY_SKY, day * 2 - 1];
    const strip = this.strip.getContext("2d")!;
    const pixels = strip.createImageData(1, height);
    for (let y = 0; y < height; y++) {
      const row = Math.max(0, Math.min(699, Math.floor(y + offset)));
      const from = a[row]!;
      const to = b[row]!;
      for (let i = 0; i < 3; i++) pixels.data[y * 4 + i] = from[i]! + (to[i]! - from[i]!) * k;
      pixels.data[y * 4 + 3] = 255;
    }
    strip.putImageData(pixels, 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.strip, 0, 0, width, height);
    if (day >= 1) return;
    for (const [x, y, bright] of this.stars) {
      const sy = (y * 1.5 - 0.5) * height * 0.85 + camera * 150;
      if (sy < 0 || sy > height) continue;
      ctx.globalAlpha = (1 - day) * (0.35 + 0.65 * bright) * (0.75 + 0.25 * Math.sin(time * 2 + x * 90));
      ctx.fillStyle = bright > 0.4 ? "#fffadf" : "#8493c4";
      ctx.fillRect(Math.floor(x * width), Math.floor(sy), bright > 0.75 ? 2 : 1, bright > 0.75 ? 2 : 1);
    }
    ctx.globalAlpha = 1;
    const mx = Math.round(width * 0.86);
    const my = Math.round((width < 400 ? this.desktop + 158 : height * 0.42) - camera * 46 + day * 190);
    const glow = ctx.createRadialGradient(mx, my, 8, mx, my, 92);
    glow.addColorStop(0, `rgb(86 108 190 / ${0.5 * (1 - day)})`);
    glow.addColorStop(1, "rgb(40 60 140 / 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(mx - 92, my - 92, 184, 184);
    this.draw("moon", mx - 19, my - 19, 1 - day);
  }

  private rowY(row: number) {
    return Math.round((this.view / this.pixel) * (this.width < 400 ? 0.69 : 0.665)) - row * this.spacing;
  }

  private focus(day: boolean) {
    return this.width < 400 ? (day ? 298 : 267) : 292;
  }

  private clouds(camera: number, day: number, time: number, now: number, p: { intro: number; setup: number; sleep: number }) {
    if (camera < 0.02) { this.computers.forEach((computer) => { computer.asleep = false; this.settle(computer, false, false); }); return; }
    const { ctx, width, height } = this;
    const travel = height + 900;
    const shift = (rate: number) => camera < 1 ? (camera - 1) * travel : (camera - 1) * height * 1.15 * rate;
    const center = width / 2;
    const drift = this.reduced ? 0 : (this.pointer.x - 0.5) * 2;
    const front = this.rowY(0);
    const rows = 1;
    const left = (rate: number) => center - 550 - drift * rate;
    const loading = p.setup > 0 && p.sleep <= 0;
    const playing = p.intro >= 1 && p.setup <= 0;
    this.computers.forEach((computer, i) => { if (computer.mini && computer.born !== null) this.mini(computer, center + computer.x - drift, this.rowY(rows) - 84 - (computer.row - 2) * 25 + computer.y * 0.6 + shift(0.7), day, time, i, p.sleep, loading ? p.setup : 1); });
    this.wide("bank0", left(2), this.rowY(rows) - 108 + shift(0.75), day);
    for (let row = rows; row >= 0; row--) {
      if (row === 0) this.wide("bank1", left(4), front - 122 + shift(0.88), day);
      this.computers.forEach((computer, i) => {
        if (computer.row !== row || computer.mini) return;
        if (computer.born === null) return this.settle(computer, false, false);
        const age = now - computer.born;
        const fall = age < 0.5 ? -(1 - span(age, 0, 0.42) ** 2) * (front + 40) : age < 0.9 ? -7 * Math.abs(Math.sin((age - 0.42) * 8)) * (1 - span(age, 0.42, 0.9)) : 0;
        const bob = this.reduced ? 0 : 2.2 * Math.sin(time * 1.3 + i * 1.7);
        const x = Math.round(center + computer.x - drift * (row ? 3 : 5));
        const y = Math.round(this.rowY(row) + computer.y + shift(row ? 0.85 : 1) + bob);
        this.computer(computer, i, x, y, fall, i < SEEDS.length && this.spark(p.intro, i) < 1 ? 0.45 : age, day, time, now, loading ? p.setup : -1, p.sleep, playing);
      });
    }
    this.wide("bank2", left(9), front - 62 + shift(1.05), day);
    this.wide("bank3", left(14), front - 22 + shift(1.2), day);
    if (loading) this.floppies(p.setup, time);
    ctx.globalAlpha = 1;
  }

  private rest(computer: Computer, index: number, now: number, sleep: number) {
    const finish = 0.16 + (index % 9) * 0.045;
    const awake = now - computer.woken;
    if (index === 0) return "work";
    if (awake < 6) return "work";
    if (awake < 7.4) return "done";
    if (sleep > finish + 0.13) return "sleep";
    return sleep > finish ? "done" : "work";
  }

  private computer(computer: Computer, index: number, x: number, y: number, fall: number, age: number, day: number, time: number, now: number, setup: number, sleep: number, playing: boolean) {
    const { ctx } = this;
    if (y < -20 || y - 90 > this.height) { computer.asleep = false; return this.settle(computer, false, false); }
    const variant = (index % 3) * 230;
    const puff = (sy: number, h: number, dy: number, k: number) => {
      for (const [tone, alpha] of [["night", day < 1 ? 1 : 0], ["day", day]] as const) {
        if (!alpha) continue;
        ctx.globalAlpha = alpha;
        const squash = age > 0.4 && age < 0.8 ? 1 + 0.16 * Math.sin(span(age, 0.4, 0.8) * Math.PI) : 1;
        ctx.drawImage(this.images.get(`puffs-${tone}`)!, variant, sy, 230, h, Math.round(x - 115 * squash), Math.round(y + dy + (squash - 1) * k), Math.round(230 * squash), h);
      }
      ctx.globalAlpha = 1;
    };
    puff(0, 50, -36, 20);
    const top = y - 82 + Math.round(fall);
    const state = this.rest(computer, index, now, sleep);
    computer.asleep = state === "sleep";
    const loaded = setup < 0 ? 1 : span(setup, 0.62 + (index % 9) * 0.028, 0.7 + (index % 9) * 0.028);
    const [sx, sy] = SCREENS[computer.side]!;
    const theme = THEMES[computer.theme]!;
    if (state !== "sleep" && loaded > 0 && day < 0.95) {
      const glow = ctx.createRadialGradient(x, top + 35, 4, x, top + 35, 74);
      glow.addColorStop(0, `${state === "done" ? "#70ebc6" : theme[1]}${Math.round(74 * (1 - day)).toString(16).padStart(2, "0")}`);
      glow.addColorStop(1, `${theme[1]}00`);
      ctx.fillStyle = glow;
      ctx.fillRect(x - 74, top - 40, 148, 148);
    }
    const sheet = this.images.get("crt")!;
    if (day < 1) ctx.drawImage(sheet, computer.theme * 100, 180 + computer.side * 90, 100, 90, x - 48, top, 100, 90);
    ctx.globalAlpha = day;
    if (day > 0) ctx.drawImage(sheet, computer.theme * 100, computer.side * 90, 100, 90, x - 48, top, 100, 90);
    ctx.globalAlpha = 1;
    this.screen(x - 48 + sx!, top + sy!, computer, state, loaded, age, time);
    if (state === "sleep") this.snore(x + 42, top + 12, time + index * 0.31, day > 0.6 ? "#6f7fc0" : "#dfe6ff");
    puff(50, 40, -27, 12);
    const labelled = playing && (this.living <= SEEDS.length ? computer.row === 0 || this.spacing > 88 : age > 0.45 && age < 2.2);
    this.settle(computer, labelled, state === "sleep" && this.arrival("bring") < 0.35, x, top);
  }

  private settle(computer: Computer, labelled: boolean, wakeable: boolean, x = 0, top = 0) {
    for (const [el, on, y] of [[computer.label, labelled, top - 5], [computer.hit, wakeable, top]] as const) {
      if (!el) continue;
      if (el.dataset.on !== String(on)) el.dataset.on = String(on);
      const inset = el === computer.label ? Math.min(el.offsetWidth / 2 + 8, this.canvas.clientWidth / 2) : 0;
      const left = Math.min(this.canvas.clientWidth - inset, Math.max(inset, x * this.pixel));
      if (on) el.style.transform = `translate(${left}px, ${y * this.pixel}px) translate(-50%, ${el === computer.label ? "-100%" : "0"})`;
    }
  }

  private screen(x: number, y: number, computer: Computer, state: string, loaded: number, age: number, time: number) {
    const { ctx } = this;
    const box = (color: string, a: number, b: number, w: number, h: number) => { ctx.fillStyle = color; ctx.fillRect(x + a, y + b, w, h); };
    const [light, mid, shade] = THEMES[computer.theme]! as [string, string, string];
    if (state === "sleep") { box("#10192f", 0, 0, 48, 39); box("#1a2745", 0, 0, 48, 1); return; }
    box("#14253e", 0, 0, 48, 39);
    box("#1d3552", 0, 0, 48, 19);
    if (age < 0.75) {
      if (age > 0.5) box("#ffffff", 0, 19 - Math.floor(19 * span(age, 0.6, 0.75)), 48, 1 + Math.floor(38 * span(age, 0.6, 0.75)));
      return;
    }
    if (loaded < 1) {
      if (loaded === 0) { if (Math.floor(time * 2) % 2) box(light, 5, 6, 4, 5); return; }
      box(shade, 6, 11, 14, 2);
      box("#33507c", 6, 20, 36, 5);
      box(light, 7, 21, Math.floor(34 * loaded), 3);
      return;
    }
    if (state === "done") {
      box("#16403f", 0, 0, 48, 39);
      ctx.fillStyle = "#70ebc6";
      for (let k = 0; k < 6; k++) ctx.fillRect(x + 14 + k, y + 18 + k, 2, 4);
      for (let k = 0; k < 12; k++) ctx.fillRect(x + 19 + k, y + 23 - k, 2, 4);
      return;
    }
    const u = (time * 0.8 + noise(computer.seed) * 40) * 3.2;
    const line = Math.floor(u);
    for (let k = 0; k < 5; k++) {
      const n = (line - 4 + k) % 60;
      const r = (q: number) => noise(computer.seed + n * 7 + q);
      const indent = [4, 4, 8, 12][Math.floor(r(1) * 4)]!;
      const first = 8 + Math.floor(r(2) * 14);
      const second = [0, 0, 7, 10][Math.floor(r(3) * 4)]!;
      const shown = k < 4 ? 99 : Math.floor((first + second + 2) * Math.min(1, (u - line) * 1.25));
      const w = Math.min(shown, first, 44 - indent);
      box([light, mid, shade][Math.floor(r(4) * 3)]!, indent, 5 + k * 6, w, 2);
      if (second && shown > first + 2) box(r(5) > 0.5 ? mid : shade, indent + first + 2, 5 + k * 6, Math.max(0, Math.min(second, shown - first - 2, 42 - indent - first)), 2);
      if (k === 4 && Math.floor(time * 5) % 2) box(light, Math.min(43, indent + Math.min(shown, first + (second ? second + 2 : 0)) + 1), 4 + k * 6, 2, 4);
    }
  }

  private mini(computer: Computer, x: number, y: number, day: number, time: number, index: number, sleep: number, setup: number) {
    const { ctx } = this;
    const age = performance.now() / 1000 - (computer.born ?? 0);
    const top = Math.round(y - (1 - span(age, 0, 0.4) ** 2) * y - 20);
    const px = Math.round(x);
    ctx.fillStyle = day > 0.5 ? "#a99cd0" : "#414b80";
    ctx.fillRect(px - 9, top, 19, 20);
    ctx.fillStyle = day > 0.5 ? "#ead2bc" : "#8a84a8";
    ctx.fillRect(px - 9, top, 16, 19);
    ctx.fillStyle = "#14253e";
    ctx.fillRect(px - 7, top + 2, 12, 9);
    computer.asleep = sleep > 0.3 + (index % 7) * 0.05;
    const off = computer.asleep || setup < 0.72 + (index % 7) * 0.02;
    if (!off) for (let k = 0; k < 3; k++) { ctx.fillStyle = THEMES[computer.theme]![k]!; ctx.fillRect(px - 5, top + 4 + k * 2, 3 + Math.floor(noise(Math.floor(time * 3) + k + index) * 6), 1); }
    ctx.fillStyle = day > 0.5 ? "#fff1dd" : "#6974b3";
    ctx.fillRect(px - 18, top + 18, 37, 2);
    ctx.fillRect(px - 12, top + 16, 9, 2);
    ctx.fillRect(px + 5, top + 17, 9, 2);
    ctx.fillRect(px - 24, top + 20, 48, 2);
  }

  private floppies(setup: number, time: number) {
    const { ctx, width, height } = this;
    const image = this.images.get("floppy")!;
    const cx = width / 2;
    const cy = Math.round(this.disk + (this.reduced ? 0 : 2 * Math.sin(time * 1.6)));
    const enter = back(span(setup, 0.02, 0.14));
    const leave = ease(span(setup, 0.9, 1));
    this.computers.forEach((computer, i) => {
      if (computer.mini) return;
      const q = span(setup, 0.5 + (i % 9) * 0.028, 0.64 + (i % 9) * 0.028);
      if (q <= 0 || q >= 1) return;
      const tx = cx + computer.x;
      const ty = this.rowY(computer.row) + computer.y - 46 + 0.15 * height;
      const e = ease(q);
      const size = Math.round(38 - 14 * e);
      ctx.drawImage(image, Math.round(cx + (tx - cx) * e - size / 2), Math.round(cy + (ty - cy) * e - Math.sin(q * Math.PI) * 34 - size / 2), size, size);
    });
    const size = 78 * enter * (1 - leave);
    const beat = setup > 0.5 && setup < 0.86 ? 1 + 0.05 * Math.abs(Math.sin(setup * 90)) : 1;
    if (size > 2) ctx.drawImage(image, Math.round(cx - (size * beat) / 2), Math.round(cy - (size * beat) / 2), Math.round(size * beat), Math.round(size * beat));
  }

  private snore(x: number, y: number, time: number, color: string) {
    const { ctx } = this;
    ctx.fillStyle = color;
    for (let k = 0; k < 3; k++) {
      const p = (time * 0.42 + k / 3) % 1;
      const s = 1 + Number(p > 0.45);
      const px = Math.round(x + p * 18 + 2 * Math.sin(p * 9));
      const py = Math.round(y - p * 26);
      ctx.globalAlpha = Math.min(1, p * 6) * Math.min(1, (1 - p) * 3);
      ctx.fillRect(px, py, 5 * s, s);
      ctx.fillRect(px + 3 * s, py + s, s, s);
      ctx.fillRect(px + 2 * s, py + 2 * s, s, s);
      ctx.fillRect(px + s, py + 3 * s, s, s);
      ctx.fillRect(px, py + 4 * s, 5 * s, s);
    }
    ctx.globalAlpha = 1;
  }

  private sprite(index: number, ox: number, oy: number, dy = 0, cut = SHEET.height, from = 0, wide = SHEET.width) {
    if (cut <= 0) return;
    this.ctx.drawImage(
      this.images.get("cat")!,
      (index % SHEET.columns) * SHEET.width + from, Math.floor(index / SHEET.columns) * SHEET.height, wide, Math.min(cut, SHEET.height),
      ox + SHEET.x + from, Math.round(oy + SHEET.y + dy), wide, Math.min(cut, SHEET.height),
    );
  }

  private desk(camera: number, day: number, time: number, now: number, intro: number, morning: number) {
    const { ctx, width, height } = this;
    const awake = day < 0.5;
    const drift = this.reduced ? 0 : (this.pointer.x - 0.5) * 2;
    const ox = Math.round(width / 2 - this.focus(!awake) - drift * 3);
    const top = this.desktop;
    const oy = Math.round(top + camera * height * 2.4);
    this.wide("high", ox - 160 + drift * 2, top + camera * height * 1.5, day);
    this.wide("city", ox - 160 + drift, top + camera * height * 1.75, day);
    const beam = (x: number) => {
      ctx.fillStyle = awake ? "#0b122c" : "#56466f";
      ctx.fillRect(x, oy - 900, 12, 1204);
      ctx.fillStyle = awake ? "#3b4474" : "#a48bb4";
      ctx.fillRect(x + 12, oy - 900, 2, 1204);
    };
    if (innerWidth >= 1200) {
      beam(Math.round(width * 0.143 - drift * 2) - 14);
      beam(Math.round(width * 0.857 - drift * 2));
    }
    this.wide("table", ox - 160, oy + 290, day);
    const edge = oy + 290 + this.images.get("table-day")!.height;
    ctx.fillStyle = awake ? "#120f2e" : "#57416f";
    if (edge < height) ctx.fillRect(0, edge, width, height - edge);
    this.both("mug", ox + 55, oy + 255, day);
    this.both("plant", ox + 490, oy + 175, day);
    const ring = morning > 0.62;
    const buzz = ring && morning < 0.99 && Math.floor(time * 1.1) % 3 === 0 ? Math.round(Math.sin(time * 70)) : 0;
    if (width >= 400 || !awake) this.draw(ring ? "phone-done" : "phone-off", ox + (width < 400 ? 348 : 392) + buzz, oy + 205);
    this.cat(ox, oy, time, now, intro, awake, morning);
  }

  private cat(ox: number, oy: number, time: number, now: number, intro: number, awake: boolean, morning: number) {
    const { ctx } = this;
    const poked = now - this.poked;
    const shut = 0.27;
    const k = !awake ? 15 : Math.min(15, Math.floor(15 * span(intro, 0.09, shut) ** 1.25 + (intro >= shut ? 1 : 0)));
    const closed = k >= 15;
    if (!closed) {
      const peek = Math.min(back(span(time, 0.5, 0.85)) * 31 + back(span(time, 1.15, 1.55)) * 30, 63);
      const lid = LIDS[k]?.[0] ?? 303;
      const off = -Math.round(peek * (1 - ease((lid - 183) / 122)));
      const x = this.pointer.x * innerWidth / this.pixel - (ox + 262);
      const y = this.pointer.y * innerHeight / this.pixel - (oy + 160);
      const idle = now - this.pointer.moved > 5;
      const wander = Math.floor(time / 1.9) % 5;
      let look = idle ? [FRAME.camera, FRAME.left, FRAME.camera, FRAME.down, FRAME.right][wander]! : y > 34 && Math.abs(x) < 130 ? FRAME.down : x < -44 ? FRAME.left : x > 44 ? FRAME.right : FRAME.camera;
      if (intro > 0.05) look = FRAME.down;
      if (k > 1) look = FRAME.squint;
      if ((time % 3.7) < 0.11 || poked < 0.5) look = poked < 0.5 ? FRAME.squint : FRAME.blink;
      this.sprite(look, ox, oy, off, 303 - off - SHEET.y);
    }
    if (closed && intro < 0.34 && awake) this.sprite(FRAME.camera, ox, oy, 0, 303 - SHEET.y);
    this.sprite(FRAME.base, ox, oy);
    this.sprite(FRAME.lid + k, ox, oy);
    const lid = LIDS[k];
    if (lid) {
      const [y0, x0, x1] = lid;
      const image = this.images.get("screen")!;
      if (k === 0) {
        ctx.drawImage(image, ox + 167, oy + 184);
        this.spinners(ox + 167, oy + 184, time);
      } else {
        for (let y = y0 + 1; y < 297; y++) {
          const t = (y - y0) / (298 - y0);
          const from = Math.round(x0 + (167 - x0) * t);
          ctx.drawImage(image, 0, Math.floor(t * 112), 190, 1, ox + from, oy + y, Math.round(x1 + (357 - x1) * t) - from, 1);
        }
      }
    }
    if (awake && intro > 0.05 && !closed) {
      const a = span(intro, 0.05, 0.065);
      const b = span(intro, 0.068, 0.085);
      const drop = (lid?.[0] ?? 303) - 183;
      if (a > 0) this.sprite(FRAME.paws, ox, oy, drop - Math.round(7 * (1 - a)), 184, 0, 126);
      if (b > 0) this.sprite(FRAME.paws, ox, oy, drop - Math.round(7 * (1 - b)), 184, 126, 138);
    }
    if (closed && (!awake || intro >= 0.34)) {
      const settle = awake ? span(intro, 0.34, 0.5) : 1;
      if (settle < 1) this.sprite(FRAME.settle + Math.floor(settle * 24.99), ox, oy);
      else {
        const breath = [0, 0, 0, 1, 2, 2, 2, 1][Math.floor(time * 3.2) % 8]!;
        const stir = morning > 0.62 && morning < 0.75;
        this.sprite(poked < 1.3 ? FRAME.eye : stir ? FRAME.ear : FRAME.sleep + breath, ox, oy);
        if (poked > 1.3) this.snore(ox + 206, oy + 246, time, awake ? "#dfe6ff" : "#6b5a94");
      }
    }
  }

  private spinners(x: number, y: number, time: number) {
    const { ctx } = this;
    const ring = [[0, -4], [3, -3], [4, 0], [3, 3], [0, 4], [-3, 3], [-4, 0], [-3, -3]] as const;
    const step = Math.floor(time * 10);
    for (let i = 0; i < 5; i++) {
      ring.forEach(([a, b], j) => {
        const q = (((step + i * 3 - j) % 8) + 8) % 8;
        ctx.fillStyle = ["#a4defc", "#75aeff", "#4b78c4", "#34508c"][Math.min(q, 3)]!;
        ctx.fillRect(x + 13 + a, y + 26 + 18 * i + b, 2, 2);
      });
    }
  }
}
