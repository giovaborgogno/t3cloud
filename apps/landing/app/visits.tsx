"use client";

import { pageview } from "@vercel/analytics";
import { Analytics } from "@vercel/analytics/next";
import { useEffect } from "react";
import { deployUrl, repoUrl } from "./site";

const EXITS = [
  [deployUrl, "/go/railway"],
  [repoUrl, "/go/github"],
] as const;

function countExit(event: MouseEvent) {
  if (event.button > 1 || !(event.target instanceof Element)) return;
  const href = event.target.closest("a")?.href;
  const path = EXITS.find(([url]) => href?.startsWith(url))?.[1];
  if (path) pageview({ path });
}

export function Visits() {
  useEffect(() => {
    document.addEventListener("click", countExit);
    document.addEventListener("auxclick", countExit);
    return () => {
      document.removeEventListener("click", countExit);
      document.removeEventListener("auxclick", countExit);
    };
  }, []);
  return <Analytics />;
}
