import { Check, Copy } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "../../lib/cn.ts";

export function CopyButton({ value, label = "Copy", className }: { readonly value: string; readonly label?: string; readonly className?: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : label}
      title={copied ? "Copied" : label}
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
      }}
      className={cn(
        "relative flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-[background-color,color,scale] duration-150 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 active:scale-[0.96]",
        className,
      )}
    >
      <Copy
        className={cn(
          "absolute size-[14px] transition-[opacity,scale,filter] duration-200 ease-[cubic-bezier(0.2,0,0,1)]",
          copied ? "scale-25 opacity-0 blur-[4px]" : "scale-100 opacity-100 blur-0",
        )}
      />
      <Check
        className={cn(
          "absolute size-[14px] text-success transition-[opacity,scale,filter] duration-200 ease-[cubic-bezier(0.2,0,0,1)]",
          copied ? "scale-100 opacity-100 blur-0" : "scale-25 opacity-0 blur-[4px]",
        )}
      />
    </button>
  );
}

export function CopyField({ value, label, mono = true }: { readonly value: string; readonly label: string; readonly mono?: boolean }) {
  return (
    <div className="flex min-w-0 items-center gap-1 rounded-md border border-input bg-muted/60 py-0.5 pr-0.5 pl-2.5">
      <span className={cn("min-w-0 flex-1 truncate text-[12.5px] select-all", mono && "font-mono")} title={value}>
        {value}
      </span>
      <CopyButton value={value} label={`Copy ${label}`} />
    </div>
  );
}
