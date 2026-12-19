"use client";

import { useEffect, useRef } from "react";
import { Setup } from "./setup";
import "./walkthrough.css";

const setupSteps = [
  {
    title: "Choose your agent.",
    text: "Connect Codex or Claude Code once with your existing account. New threads use that connection automatically.",
  },
  {
    title: "Connect GitHub.",
    text: "Give your agent access to private repos so it can open pull requests and follow CI runs. You can skip this step.",
  },
  {
    title: "Pair T3 Code.",
    text: "Pair once per device, on desktop or in your browser. Each repo in your environment appears as a T3 Code project.",
  },
  {
    title: "Start your first thread.",
    text: "Open a project and send your first prompt. Berth starts a cloud sandbox for that thread and runs your agent there.",
  },
];

const steps = [
  {
    title: "Build once.",
    text: "Berth clones your repos, runs your setup script and snapshots the result. New threads start with dependencies already installed.",
  },
  {
    title: "One sandbox per thread.",
    text: "Each thread starts from the same snapshot with its own filesystem, processes and compute. Parallel builds and test suites stay off your laptop.",
  },
  {
    title: "Close your laptop.",
    text: "Your agents keep running. Review diffs and approve commands from your phone, then pick up the same thread on desktop.",
  },
];

function followScroll(root: HTMLDivElement) {
  const stage = root.querySelector(".stage");
  const track = root.querySelector(".setup-track");
  const intro = track?.querySelector("article");
  const articles = Array.from(root.querySelectorAll(".steps > article"));
  const tour = root.closest("section");
  if (!stage || !track || !intro || !tour) return;
  let frame = 0;

  const update = () => {
    frame = 0;
    const scene = stage.getBoundingClientRect();
    const first = track.getBoundingClientRect();
    const stacked = first.left < scene.right && first.right > scene.left;
    const inset = stacked ? scene.height : 0;
    const focus = inset + (window.innerHeight - inset) * (stacked ? 0.44 : 0.5);
    const top = Math.round(Math.max(inset, focus - intro.offsetHeight / 2));
    const secondScreen = Math.max(tour.getBoundingClientRect().top + 100, first.top - top);
    const remaining = setupSteps.length - 1;
    const distance = Math.max(1, (first.bottom - focus - secondScreen) / remaining);
    const phase = secondScreen > 0 ? 0 : Math.min(remaining, 1 + Math.floor(-secondScreen / distance));
    const step = articles.filter(article => article.getBoundingClientRect().top <= focus).length;
    if (intro.style.top !== `${top}px`) intro.style.top = `${top}px`;
    if (root.dataset.step !== String(step)) root.dataset.step = String(step);
    if (root.dataset.setup !== String(phase)) root.dataset.setup = String(phase);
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
  resize.observe(intro);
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
  useEffect(() => {
    if (root.current) return followScroll(root.current);
  }, []);
  return (
    <div className="walkthrough" ref={root} data-step="0" data-setup="0">
      <Scene />
      <div className="steps">
        <div className="setup-track">
          <article>
            <span aria-hidden="true">01</span>
            <div className="setup-captions">
              {setupSteps.map(({ title, text }) => (
                <div key={title}>
                  <h3>{title}</h3>
                  <p>{text}</p>
                </div>
              ))}
            </div>
          </article>
        </div>
        {steps.map(({ title, text }, index) => (
          <article key={title}>
            <span aria-hidden="true">0{index + 2}</span>
            <h3>{title}</h3>
            <p>{text}</p>
          </article>
        ))}
      </div>
    </div>
  );
}
