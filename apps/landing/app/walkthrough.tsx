"use client";

import { useEffect, useRef, useState } from "react";
import { Setup } from "./setup";
import "./walkthrough.css";

const steps = [
  {
    id: "setup-agent",
    title: "Choose your agent.",
    text: "Connect Codex or Claude Code once with your existing account. New threads use that connection automatically.",
  },
  {
    id: "setup-github",
    title: "Connect GitHub.",
    text: "Give your agent access to private repos so it can open pull requests and follow CI runs. You can skip this step.",
  },
  {
    id: "setup-pair",
    title: "Pair T3 Code.",
    text: "Pair once per device, on desktop or in your browser. Each repo in your environment appears as a T3 Code project.",
  },
  {
    id: "setup-ready",
    title: "Start your first thread.",
    text: "Open a project and send your first prompt. t3cloud starts a cloud sandbox for that thread and runs your agent there.",
  },
  {
    id: "build",
    title: "Build once.",
    text: "t3cloud clones your repos, runs your setup script and snapshots the result. New threads start with dependencies already installed.",
  },
  {
    id: "parallel",
    title: "One sandbox per thread.",
    text: "Each thread starts from the same snapshot with its own filesystem, processes and compute. Parallel builds and test suites stay off your laptop.",
  },
  {
    id: "phone",
    title: "Close your laptop.",
    text: "Your agents keep running. Review diffs and approve commands from your phone, then pick up the same thread on desktop.",
  },
];

function followScroll(root: HTMLDivElement, setActive: (index: number) => void) {
  const stage = root.querySelector(".stage");
  const articles = Array.from(root.querySelectorAll(".steps > article"));
  if (!stage || !articles.length) return;
  let frame = 0;

  const update = () => {
    frame = 0;
    const scene = stage.getBoundingClientRect();
    const first = articles[0].getBoundingClientRect();
    const stacked = first.left < scene.right && first.right > scene.left;
    const inset = stacked ? scene.height : 0;
    const focus = inset + (window.innerHeight - inset) * (stacked ? 0.44 : 0.5);
    const index = articles.findIndex(article => article.getBoundingClientRect().bottom > focus);
    setActive(index < 0 ? articles.length - 1 : index);
  };

  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }

  const observer = new IntersectionObserver(([entry]) => {
    if (entry.isIntersecting) {
      schedule();
      window.addEventListener("scroll", schedule, { passive: true });
    } else {
      window.removeEventListener("scroll", schedule);
    }
  });
  observer.observe(root);
  const resize = new ResizeObserver(schedule);
  resize.observe(stage);
  resize.observe(root);
  window.addEventListener("resize", schedule);

  return () => {
    observer.disconnect();
    resize.disconnect();
    window.removeEventListener("scroll", schedule);
    window.removeEventListener("resize", schedule);
    cancelAnimationFrame(frame);
  };
}

type ThreadProps = {
  agent: "codex" | "claude";
  children: string;
  status: string;
};

function Thread({ agent, children, status }: ThreadProps) {
  return (
    <div className="thread">
      <i className={agent} />
      <div>{children}<small>{status}</small></div>
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
        <path d="M7 19a5 5 0 0 1-.65-9.96A6.5 6.5 0 0 1 19 10.6 4.25 4.25 0 0 1 18 19Z" />
      </svg>
    </div>
  );
}

function Scene() {
  return (
    <div className="stage" aria-hidden="true" data-nosnippet="">
      <div className="frame">
        <div className="scene">
          <div className="sunset" />
          <div className="moonlight" />
          <Setup />
          <div className="laptop">
            <div className="lid">
              <div className="toolbar"><i />T3 Code</div>
              <div className="project">
                <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
                  <path d="M2 5q0-1 1-1h5l2 2h7q1 0 1 1v8q0 1-1 1H3q-1 0-1-1z" />
                </svg>
                bay-weather
              </div>
              <div className="prompt">
                <span className="placeholder">Message Codex</span>
                <span className="request">Add dark mode.</span>
                <span className="send">↑</span>
              </div>
            </div>
            <div className="base" />
          </div>
          <div className="threads">
            <Thread agent="codex" status="Editing Weather.tsx">Add dark mode</Thread>
            <Thread agent="claude" status="Running tests">Fix the forecast</Thread>
            <Thread agent="codex" status="Indexing cities">Speed up search</Thread>
          </div>
          <div className="phone">
            <div className="notch" />
            <div className="conversation">bay-weather</div>
            <div className="message">Add dark mode.</div>
            <div className="reply"><i className="codex" />Dark mode is ready.</div>
            <div className="weather"><div /><span>San Francisco<strong>68°</strong></span></div>
            <div className="composer">Reply to Codex <span>↑</span></div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function Walkthrough() {
  const root = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  useEffect(() => {
    if (root.current) return followScroll(root.current, setActive);
  }, []);
  return (
    <div className="walkthrough" ref={root} data-step={steps[active].id}>
      <Scene />
      <div className="steps">
        {steps.map(({ id, title, text }, index) => (
          <article key={id} aria-current={active === index ? "step" : undefined}>
            <span aria-hidden="true">0{index + 1}</span>
            <h3>{title}</h3>
            <p>{text}</p>
          </article>
        ))}
      </div>
    </div>
  );
}
