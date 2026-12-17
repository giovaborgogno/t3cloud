import { useMemo } from "react";
import { buttonVariants } from "../components/ui/button.tsx";
import { CopyField } from "../components/ui/copy.tsx";
import { AuthLayout } from "./auth-layout.tsx";

export function PairPage() {
  const token = useMemo(() => new URLSearchParams(window.location.hash.slice(1)).get("token"), []);
  const host = window.location.origin;
  const hosted = token
    ? `https://app.t3.codes/pair?host=${encodeURIComponent(host)}&label=berth#token=${encodeURIComponent(token)}`
    : null;

  return (
    <AuthLayout title="Connect T3 Code" description="This is a pairing link for T3 Code. It connects one T3 Code app to this berth.">
      {token && hosted ? (
        <div className="grid gap-5">
          <a href={hosted} className={buttonVariants({ variant: "primary", className: "h-9 w-full" })}>
            Open in T3 Code on the web
          </a>
          <div className="grid gap-2">
            <p className="text-[13px] text-muted-foreground">
              Using the T3 Code desktop app? Add a remote environment there and paste this link:
            </p>
            <CopyField value={window.location.href} label="pairing link" />
          </div>
          <p className="text-xs text-muted-foreground">
            The link works once and expires 10 minutes after it was made. If it has expired, make a new one in berth with
            Connect T3 Code.
          </p>
        </div>
      ) : (
        <p className="rounded-lg bg-muted px-3.5 py-3 text-center text-[13px] text-muted-foreground">
          This link has no pairing token. Make a new one in berth with Connect T3 Code.
        </p>
      )}
    </AuthLayout>
  );
}
