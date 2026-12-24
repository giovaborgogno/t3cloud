import type { ReactNode } from "react";
import { cn } from "../../lib/cn.ts";

export function Card({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  return <section className={cn("rounded-[10px] bg-surface shadow-card", className)}>{children}</section>;
}

export function CardHeader({ title, description, action }: { readonly title: ReactNode; readonly description?: ReactNode; readonly action?: ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 border-b px-4 py-3">
      <div className="grid gap-0.5">
        <h2 className="text-[13.5px] font-semibold">{title}</h2>
        {description ? <p className="text-[13px] text-muted-foreground">{description}</p> : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-2">{action}</div> : null}
    </div>
  );
}

export function PageHeader({ title, description, action }: { readonly title: ReactNode; readonly description?: ReactNode; readonly action?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="grid min-w-0 gap-1">
        <h1 className="truncate text-xl font-semibold tracking-[-0.01em]">{title}</h1>
        {description ? <div className="text-[13px] text-muted-foreground">{description}</div> : null}
      </div>
      {action ? <div className="flex flex-wrap items-center gap-2">{action}</div> : null}
    </header>
  );
}
