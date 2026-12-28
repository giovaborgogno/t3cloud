"use client";

import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { Cloud, COLORS, Computer, type Mood, Puff } from "./cloud";
import { still, useSeen } from "./live";

const ASKS = [
  ["delete half the code.\nbreak nothing.", COLORS.sky],
  ["get CI under\n1 minute.", COLORS.orange],
  ["make it\n10x faster.", COLORS.pink],
  ["why is the\nbuild red", COLORS.ink],
  ["fix every\nflaky test", COLORS.sky],
  ["port it\nto bun", COLORS.orange],
  ["kill the\nlast any", COLORS.pink],
] as const;
const SEATS = [{ side: 1, row: 0, small: 0 }, { side: -1, row: 0, small: -1 }, { side: 1, row: 1, small: 1 }, { side: -1, row: 1, small: 2 }];
const BODIES = [COLORS.yellow, COLORS.pink, COLORS.orange, COLORS.sky];
const MOODS: Mood[] = ["happy", "prompt", "wide", "wink"];

type Turn = { ask: number; typed: number; sent: boolean };

export function Hero({ children }: { children: ReactNode }) {
  const root = useRef<HTMLElement>(null);
  const seen = useSeen(root, 0.2);
  const [turn, setTurn] = useState<Turn>({ ask: 0, typed: 0, sent: false });
  const [text, color] = ASKS[turn.ask % ASKS.length]!;
  const bg = turn.sent ? COLORS.green : color;
  const running = Math.min(SEATS.length, turn.ask + (turn.sent ? 1 : 0));

  useEffect(() => {
    if (still()) { setTurn({ ask: 2, typed: 99, sent: false }); return; }
    if (!seen) return;
    const wait = turn.sent ? 620 : turn.typed < text.length ? 34 + (turn.typed % 5) * 9 : 760;
    const timer = setTimeout(() => {
      setTurn((now) => now.sent ? { ask: now.ask + 1, typed: 0, sent: false } : now.typed < text.length ? { ...now, typed: now.typed + 1 } : { ...now, sent: true });
    }, turn.ask === 0 && turn.typed === 0 ? 500 : wait);
    return () => clearTimeout(timer);
  }, [seen, turn, text]);
  useEffect(() => { dispatchEvent(new Event("tone")); }, [bg]);

  return (
    <section ref={root} id="top" className="hero" data-scene data-bg={bg} data-ink={COLORS.white} style={{ "--bg": bg, "--ink": COLORS.white } as CSSProperties}>
      <h1>each T3 Code thread<br /> gets its own VM</h1>
      <p>Cloud environments you host yourself. Free and open source.</p>
      {children}
      <div className="composer" key={turn.ask} data-sent={turn.sent}>
        <p aria-hidden="true">{text.slice(0, turn.typed)}{!turn.sent && <b />}</p>
        <div>
          <Cloud fill={turn.sent ? COLORS.green : COLORS.sky} eyes={COLORS.white} mood={turn.sent ? "happy" : "prompt"} />
          <span aria-hidden="true">Run on threadcloud</span>
          <button type="button" aria-label="Send the prompt" onClick={() => setTurn((now) => ({ ...now, typed: 99, sent: true }))}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20V4M5 11l7-7 7 7" /></svg>
          </button>
        </div>
      </div>
      <div className="crew" aria-hidden="true">
        {SEATS.slice(0, running).map((seat, i) => (
          <div key={i} style={{ "--side": seat.side, "--row": seat.row, "--small": seat.small } as CSSProperties} data-edge={i > 2}>
            <Computer body={BODIES[i] === bg ? COLORS.ink : BODIES[i]!} mood={turn.sent ? "happy" : MOODS[i]} beat={i} />
            <Puff />
          </div>
        ))}
      </div>
    </section>
  );
}
