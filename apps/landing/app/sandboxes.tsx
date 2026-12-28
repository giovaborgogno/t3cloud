"use client";

import { type CSSProperties, useState } from "react";
import { Cloud, COLORS, type Mood, Section } from "./cloud";

const { white, ink, orange, green, pink, sky, yellow } = COLORS;
const TILES: [string, string, string, string, Mood][] = [
  ["E2B", yellow, ink, ink, "wide"], ["Vercel", white, ink, ink, "prompt"], ["Daytona", orange, white, white, "happy"],
  ["Instabox", green, white, ink, "squint"], ["Freestyle", pink, yellow, ink, "wink"], ["Boat", sky, white, white, "happy"],
];
const NEXT: Record<Mood, Mood> = { wide: "happy", prompt: "squint", happy: "wide", squint: "happy", wink: "happy", sleep: "wide" };

function Tile({ name, bg, fill, color, mood, beat }: { name: string; bg: string; fill: string; color: string; mood: Mood; beat: number }) {
  const [face, setFace] = useState(mood);
  return (
    <li style={{ "--bg": bg, "--ink": color } as CSSProperties} onPointerEnter={() => setFace(NEXT[mood])} onPointerLeave={() => setFace(mood)}>
      <Cloud fill={fill} eyes={bg} mood={face} beat={beat} />
      {name}
    </li>
  );
}

export function Sandboxes() {
  return (
    <>
      <Section bg={green} className="favorite">
        <h2>
          <span>use your</span>
          <span className="swap"><span className="badge"><Cloud fill={white} eyes={green} mood="happy" /></span>favorite</span>
          <span>sandbox</span>
        </h2>
      </Section>
      <Section bg={ink} className="tiles">
        <ul>{TILES.map(([name, bg, fill, color, mood], i) => <Tile key={name} {...{ name, bg, fill, color, mood }} beat={i} />)}</ul>
        <p>Also Upstash Box, Superserve, Agent37, Docker, Luxor, Styne, Maritime and Buddy.</p>
      </Section>
    </>
  );
}
