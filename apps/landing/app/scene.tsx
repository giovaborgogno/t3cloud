"use client";

import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { Cue, Words } from "./words";
import { type Agent, type Status, World } from "./world";

const NAMES: Record<Agent, string> = { claude: "Claude", codex: "Codex" };
const COUNTS = ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
const PROVIDERS = ["E2B", "Daytona", "Freestyle", "Upstash Box", "Vercel Sandbox", "Superserve", "Agent37", "Docker", "Luxor", "Styne", "Maritime", "Instabox", "Buddy"];

function count(n: number) {
  return COUNTS[n] ?? String(n);
}

function pill({ act, threads, asleep, closed }: Status) {
  if (act === "sleep" && asleep) return asleep === 1 ? "1 computer asleep" : `${asleep} computers asleep`;
  if (act === "bring") return "13 sandbox providers";
  if (act === "morning") return "Good morning";
  if (act === "install") return "Free and open source";
  return closed ? `Laptop closed, ${threads} threads running` : `${threads} threads running`;
}

function Logo({ agent }: { agent: Agent }) {
  return <i className={agent} aria-hidden="true" />;
}

function AgentPill() {
  const [agent, setAgent] = useState<Agent>("claude");
  const [width, setWidth] = useState<number>();
  const names = useRef<Record<Agent, HTMLSpanElement | null>>({ claude: null, codex: null });
  useEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => setAgent((now) => (now === "claude" ? "codex" : "claude")), 2600);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    const measure = () => setWidth(names.current[agent]?.offsetWidth);
    measure();
    void document.fonts.ready.then(measure);
    addEventListener("resize", measure);
    return () => removeEventListener("resize", measure);
  }, [agent]);
  return (
    <span className="agent-pill" data-agent={agent} style={{ width }}>
      {(["claude", "codex"] as const).map((name) => (
        <span key={name} ref={(el) => { names.current[name] = el; }} data-shown={name === agent}><Logo agent={name} />{NAMES[name]}</span>
      ))}
    </span>
  );
}

function Composer() {
  return (
    <div className="composer" data-composer data-agent="claude" aria-hidden="true">
      <p><span data-typed /><b /></p>
      <div>
        {(["claude", "codex"] as const).map((agent) => <span key={agent} className={`picker for-${agent}`}><Logo agent={agent} />{NAMES[agent]}</span>)}
        <span className="picker">
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="M4.6 12.8a3 3 0 0 1-.4-6 4 4 0 0 1 7.7 .6 2.7 2.7 0 0 1-.4 5.4Z" /></svg>
          Run on t3cloud
        </span>
        <span className="send">
          <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M8 13V3m-4 4 4-4 4 4" /></svg>
        </span>
      </div>
    </div>
  );
}

export function Scene({ brand, actions, deploy, repo, children }: { brand: ReactNode; actions: ReactNode; deploy: string; repo: string; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const world = useRef<World>(null);
  const [status, setStatus] = useState<Status>({ act: "intro", threads: 5, asleep: 0, closed: false, day: false });
  useEffect(() => {
    const made = new World(canvas.current!, layer.current!, root.current!, setStatus);
    world.current = made;
    return () => made.destroy();
  }, []);
  const total = count(status.threads);
  return (
    <div className="world" ref={root} data-day={status.day} data-at={status.act}>
      <nav className="top" aria-label="Main">
        <a href="#top" className="home">{brand}</a>
        <p className="status" data-closed={status.closed}><b />{pill(status)}</p>
        <div>
          <a href={repo}>GitHub</a>
          <a href={deploy} className="deploy">Deploy</a>
        </div>
      </nav>
      <canvas ref={canvas} data-desk="true" aria-hidden="true" />
      <button type="button" className="cat" tabIndex={-1} aria-hidden="true" onClick={() => world.current?.poke()} />
      <div className="labels" ref={layer} />

      <section className="act intro" data-act="intro" id="top">
        <div className="stage">
          <div className="cue hero" data-cue="0 0.055" data-on="true">
            <h1 aria-label="Every Claude or Codex thread gets its own computer.">
              <span aria-hidden="true">
                <Words>Every</Words><span className="word" style={{ "--i": 1 } as CSSProperties}><AgentPill /></span> <Words from={2}>thread</Words><br />
                <Words from={3}>gets its own computer.</Words>
              </span>
            </h1>
            <p>t3cloud adds cloud environments to T3 Code. You host it yourself.</p>
            {actions}
          </div>
          <Cue at="0.075 0.3" className="line"><h2><Words>You can close your laptop.</Words></h2></Cue>
          <Cue at="0.33 0.62" className="line"><h2><Words>Your agents keep working.</Words></h2></Cue>
        </div>
      </section>

      <section className="act play" data-act="play">
        <div className="stage">
          <Cue at="0 0.97" className="line">
            <h2><Words>{`${total} threads, ${total.toLowerCase()} computers.`}</Words></h2>
            <p>Each cloud sandbox has its own CPU, memory and disk space.</p>
          </Cue>
          <Cue at="0 0.97" className="dock"><Composer /></Cue>
        </div>
      </section>

      <section className="act setup" data-act="setup">
        <div className="stage">
          <Cue at="0 0.96" className="line">
            <h2><Words>Set up your environment once.</Words></h2>
            <p>New threads use the repos, dependencies and secrets you configured.</p>
          </Cue>
          {["repos", "dependencies", "secrets"].map((name, i) => (
            <Cue key={name} at={`0.07 ${0.34 + i * 0.05}`} className={`chip chip-${i}`}>{name}</Cue>
          ))}
        </div>
      </section>

      <section className="act sleep" data-act="sleep">
        <div className="stage">
          <Cue at="0 0.96" className="line">
            <h2><Words>Idle computers go to sleep.</Words></h2>
            <p>You can read the saved conversation while the computer sleeps and send a message to wake it.</p>
          </Cue>
          <Cue at="0.45 0.96" className="hint">Tap a computer to wake it</Cue>
        </div>
      </section>

      <section className="act bring" data-act="bring">
        <Cue at="0 1" className="duo">
          <div className="crt left" aria-hidden="true"><Logo agent="claude" /></div>
          <div className="crt right" aria-hidden="true"><Logo agent="codex" /></div>
          <h2><Words>Use your existing subscription.</Words></h2>
          <p>Sign in with your Claude or ChatGPT subscription, or use an API key.</p>
        </Cue>
        <Cue at="0 1" className="where">
          <h2><Words>Choose where your threads run.</Words></h2>
          <div className="marquee">
            {[0, 1, 2].map((copy) => (
              <ul key={copy} aria-hidden={copy > 0}>{PROVIDERS.map((name) => <li key={name}>{name}</li>)}</ul>
            ))}
          </div>
        </Cue>
      </section>

      <section className="act morning" data-act="morning">
        <div className="stage">
          <Cue at="0.36 1" className="line">
            <h2><Words>Leave the cat where it is.</Words></h2>
            <p>Turn on notifications to hear when your agent finishes or needs you, then open the same thread on your phone.</p>
          </Cue>
          <Cue at="0.62 1" className="bubble"><Logo agent="claude" /><span><b>Agent finished</b>Make search 100x faster</span></Cue>
        </div>
      </section>

      <section className="act install" data-act="install" id="install">{children}</section>
    </div>
  );
}
