import type { CSSProperties, ReactNode } from "react";

export function Words({ children, from = 0 }: { children: string; from?: number }) {
  return children.split(" ").map((word, i) => (
    <span key={`${i}-${word}`}>
      <span className="word" style={{ "--i": from + i } as CSSProperties}>{word}</span>{" "}
    </span>
  ));
}

export function Cue({ at, className = "", children }: { at: string; className?: string; children: ReactNode }) {
  return <div className={`cue ${className}`} data-cue={at} data-on="false">{children}</div>;
}
