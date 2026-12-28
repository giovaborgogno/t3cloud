import type { CSSProperties, ReactNode } from "react";

export type Mood = "prompt" | "happy" | "sleep" | "wide" | "squint" | "wink";
export const COLORS = { white: "#ffffff", ink: "#0b0d24", orange: "#ff8a1f", green: "#12c98b", pink: "#ff5fa8", sky: "#3f9bff", yellow: "#ffcf33" };
export const CHEVRON = "328,207 563,422 328,627 236,545 389,422 236,289";
export const PUFFS = [[236, 483, 236], [514, 318, 318], [765, 493, 226]] as const;

function Eye({ x, y, children }: { x: number; y: number; children: ReactNode }) {
  return <g transform={`translate(${x} ${y})`}><g className="lid">{children}</g></g>;
}

const chevron = (turn: number, size = 0.72) => <polygon points={CHEVRON} transform={`rotate(${turn}) scale(${size}) translate(-400 -417)`} />;
const dot = <rect x={-62} y={-105} width={124} height={210} rx={62} />;
const bar = <rect x={-95} y={-42} width={190} height={84} />;
const PAIRS: Record<Exclude<Mood, "prompt">, [ReactNode, ReactNode]> = {
  happy: [chevron(-90), chevron(-90)],
  sleep: [bar, bar],
  wide: [dot, dot],
  squint: [chevron(0), chevron(180)],
  wink: [dot, bar],
};

function Face({ mood, color }: { mood: Mood; color: string }) {
  return (
    <g className="gaze" fill={color}>
      {mood === "prompt" ? (
        <>
          <Eye x={400} y={417}>{chevron(0, 1)}</Eye>
          <rect className="caret" x={563} y={514} width={225} height={102} />
        </>
      ) : (
        <>
          <Eye x={340} y={425}>{PAIRS[mood][0]}</Eye>
          <Eye x={668} y={425}>{PAIRS[mood][1]}</Eye>
        </>
      )}
    </g>
  );
}

type Look = { mood?: Mood; className?: string; beat?: number };

export function Cloud({ fill = "currentColor", eyes = "var(--bg)", mood = "prompt", className = "", beat = 0, children }: Look & { fill?: string; eyes?: string; children?: ReactNode }) {
  return (
    <svg className={`cloud looks ${className}`} viewBox="0 0 991 720" aria-hidden="true" style={{ "--beat": beat } as CSSProperties}>
      <g fill={fill}>
        {PUFFS.map(([x, y, r]) => <circle key={x} cx={x} cy={y} r={r} />)}
        <rect x={236} y={400} width={529} height={319} />
      </g>
      {children ?? <Face mood={mood} color={eyes} />}
    </svg>
  );
}

export function Computer({ body, mood = "prompt", className = "", beat = 0 }: Look & { body: string }) {
  const dark = body === COLORS.ink;
  const screen = dark ? COLORS.white : COLORS.ink;
  return (
    <svg className={`computer looks ${className}`} viewBox="0 0 500 490" aria-hidden="true" style={{ "--beat": beat } as CSSProperties}>
      <g fill={body}>
        <rect x={150} y={400} width={200} height={90} rx={20} />
        <rect x={90} y={446} width={320} height={44} rx={22} />
        <rect width={500} height={420} rx={78} />
      </g>
      <rect x={48} y={48} width={404} height={290} rx={42} fill={screen} />
      <circle cx={420} cy={380} r={13} fill={screen} />
      <g transform="translate(73 38) scale(.36)"><Face mood={mood} color={dark ? COLORS.ink : COLORS.white} /></g>
    </svg>
  );
}

export function Puff() {
  return (
    <svg className="puff" viewBox="0 0 500 180" fill="#fff" aria-hidden="true">
      <rect y={80} width={500} height={100} rx={50} />
      <circle cx={125} cy={86} r={62} />
      <circle cx={245} cy={74} r={74} />
      <circle cx={368} cy={88} r={58} />
    </svg>
  );
}

export function Cloudy({ children, looks }: { children: string; looks: readonly [string, string, Mood][] }) {
  let seen = 0;
  return (
    <>
      <span className="sr">{children}</span>
      <span aria-hidden="true">
        {children.split(" ").map((word) => (
          <span key={word} className="word">
            {word.split(/(o)/).map((part, i) => {
              if (part !== "o") return part;
              const [fill, eyes, mood] = looks[seen++ % looks.length]!;
              return <Cloud key={i} className="letter" fill={fill} eyes={eyes} mood={mood} beat={seen} />;
            })}
          </span>
        ))}
      </span>
    </>
  );
}

export function Section({ bg, ink = COLORS.white, className = "", id, children }: { bg: string; ink?: string; className?: string; id?: string; children: ReactNode }) {
  return (
    <section id={id} className={className} data-scene data-bg={bg} data-ink={ink} style={{ "--bg": bg, "--ink": ink } as CSSProperties}>
      {children}
    </section>
  );
}
