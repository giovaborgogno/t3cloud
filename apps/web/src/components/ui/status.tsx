import type { ReactNode } from "react";
import { cn } from "../../lib/cn.ts";

export type Tone = "neutral" | "success" | "danger" | "warning" | "info";

const tones: Record<Tone, { dot: string; text: string }> = {
  neutral: { dot: "bg-muted-foreground/50", text: "text-muted-foreground" },
  success: { dot: "bg-success", text: "text-foreground" },
  danger: { dot: "bg-danger", text: "text-danger" },
  warning: { dot: "bg-warning", text: "text-foreground" },
  info: { dot: "bg-info", text: "text-foreground" },
};

export function Status({ tone, live, children, className }: { readonly tone: Tone; readonly live?: boolean; readonly children: ReactNode; readonly className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-[13px]", tones[tone].text, className)}>
      <span className={cn("size-1.5 shrink-0 rounded-full", tones[tone].dot, live && "animate-pulse-dot")} aria-hidden="true" />
      {children}
    </span>
  );
}

export function Badge({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  return (
    <span className={cn("inline-flex h-5 items-center rounded-[5px] bg-muted px-1.5 font-mono text-[11.5px] text-muted-foreground shadow-[inset_0_0_0_1px_var(--border)]", className)}>
      {children}
    </span>
  );
}
