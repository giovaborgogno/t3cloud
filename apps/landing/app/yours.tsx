"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Cloud, COLORS } from "./cloud";
import { still, useSeen } from "./live";

const AGENTS = [
  { name: "Claude", logo: "/providers/claudeAgent.svg", bg: COLORS.orange },
  { name: "Codex", logo: "/providers/codex.svg", bg: COLORS.ink },
] as const;

export function Yours() {
  const root = useRef<HTMLElement>(null);
  const seen = useSeen(root);
  const [now, setNow] = useState(0);
  const { name, logo, bg } = AGENTS[now]!;
  useEffect(() => {
    if (!seen || still()) return;
    const timer = setInterval(() => setNow((n) => (n + 1) % AGENTS.length), 1900);
    return () => clearInterval(timer);
  }, [seen]);
  useEffect(() => { dispatchEvent(new Event("tone")); }, [bg]);
  return (
    <section ref={root} className="yours" data-scene data-bg={bg} data-ink={COLORS.white} style={{ "--bg": bg, "--ink": COLORS.white } as CSSProperties}>
      <h2>
        <span className="sr">use your Claude or Codex subscription</span>
        <span aria-hidden="true">use your</span>
        <span aria-hidden="true" className="swap" key={name}>
          <span className="badge"><Cloud fill={COLORS.white}><image href={logo} x={334} y={196} width={360} height={360} /></Cloud></span>{name}
        </span>
        <span aria-hidden="true">subscription</span>
      </h2>
      <p>Sign in with your Claude or ChatGPT subscription, or use an API key.</p>
    </section>
  );
}
