import { AlertCircle } from "lucide-react";
import type { ReactNode } from "react";
import { T3CloudError } from "@t3cloud/contract";
import { errorMessage } from "../../lib/api.ts";
import { cn } from "../../lib/cn.ts";
import { Button } from "./button.tsx";
import { Spinner } from "./spinner.tsx";

export function Loading({ label = "Loading", className }: { readonly label?: string; readonly className?: string }) {
  return (
    <div className={cn("flex items-center gap-2 px-4 py-10 text-[13px] text-muted-foreground", className)} role="status">
      <Spinner />
      {label}
    </div>
  );
}

export function ErrorState({ error, onRetry, className }: { readonly error: unknown; readonly onRetry?: () => void; readonly className?: string }) {
  return (
    <div role="alert" className={cn("flex items-start gap-2.5 rounded-lg bg-danger-soft px-3.5 py-3 text-[13px]", className)}>
      <AlertCircle className="mt-px size-4 shrink-0 text-danger" />
      <div className="flex-1 text-foreground">{errorMessage(error)}</div>
      {onRetry && !(error instanceof T3CloudError && !error.retryable) ? (
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      ) : null}
    </div>
  );
}

export function Empty({ title, children, action }: { readonly title: ReactNode; readonly children?: ReactNode; readonly action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-6 py-12 text-center">
      <p className="text-[13px] font-medium">{title}</p>
      {children ? <p className="max-w-sm text-[13px] text-muted-foreground">{children}</p> : null}
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}
