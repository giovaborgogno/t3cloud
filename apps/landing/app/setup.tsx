"use client";

import { type CSSProperties, useEffect, useRef, useState } from "react";
import { Cloud, COLORS, Computer, Puff } from "./cloud";
import { still, useSeen } from "./live";

const CHIPS = [["repos", COLORS.orange, COLORS.white], ["dependencies", COLORS.pink, COLORS.white], ["secrets", COLORS.yellow, COLORS.ink]] as const;
const COPIES = [COLORS.orange, COLORS.pink, COLORS.ink];
const LAST = 9;

export function Setup() {
  const root = useRef<HTMLElement>(null);
  const seen = useSeen(root);
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (still()) { setStep(5); return; }
    if (!seen) return;
    const timer = setInterval(() => setStep((now) => (now + 1) % LAST), 620);
    return () => clearInterval(timer);
  }, [seen]);
  return (
    <section ref={root} className="setup" data-scene data-bg={COLORS.white} data-ink={COLORS.ink} style={{ "--bg": COLORS.white, "--ink": COLORS.ink } as CSSProperties}>
      <div>
        <h2>set up your environment once</h2>
        <p>New threads use the repos, dependencies and secrets you configured.</p>
      </div>
      <div className="bowl" aria-hidden="true" data-made={step >= 5}>
        {CHIPS.map(([name, bg, ink], i) => <span key={name} className={`chip chip-${i}`} data-in={step > i + 1} style={{ background: bg, color: ink }}>{name}</span>)}
        <div className="eater" key={step > 1 && step < 5 ? step : 0} data-gulp={step > 1 && step < 5}>
          <Cloud fill={COLORS.sky} eyes={COLORS.white} mood={step > 1 && step < 5 ? "squint" : step >= 5 ? "happy" : "wide"} />
        </div>
        {COPIES.map((body, i) => <div key={body} className="copy" data-in={step >= 5} style={{ "--i": i } as CSSProperties}><Computer body={body} mood="happy" beat={i} /></div>)}
      </div>
    </section>
  );
}

const ROW = [COLORS.orange, COLORS.pink, COLORS.sky, COLORS.yellow, COLORS.green, COLORS.pink, COLORS.sky, COLORS.orange];

function Sleeper({ body, beat }: { body: string; beat: number }) {
  const [awake, setAwake] = useState(0);
  useEffect(() => {
    if (!awake) return;
    const timer = setTimeout(() => setAwake(0), 4200);
    return () => clearTimeout(timer);
  }, [awake]);
  return (
    <button type="button" aria-label={`Wake VM ${beat + 1}`} data-awake={awake > 0} style={{ "--i": beat } as CSSProperties} onClick={() => setAwake((n) => n + 1)}>
      <span key={awake}><Computer body={body} mood={awake ? "happy" : "sleep"} beat={beat} /></span>
      <Puff />
      {!awake && <i aria-hidden="true"><b>z</b><b>z</b><b>z</b></i>}
    </button>
  );
}

export function Sleepers() {
  return (
    <section className="sleepers" data-scene data-bg={COLORS.ink} data-ink={COLORS.white} style={{ "--bg": COLORS.ink, "--ink": COLORS.white } as CSSProperties}>
      <h2>idle VMs go to sleep</h2>
      <p>You can read the saved conversation while a VM sleeps. Send a message to wake it, or tap one here.</p>
      <div>{ROW.map((body, i) => <Sleeper key={i} body={body} beat={i} />)}</div>
    </section>
  );
}
