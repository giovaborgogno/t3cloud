import { connectionsCreate, connectionsList, type OutputOf } from "@berth/contract";
import { useQueryClient } from "@tanstack/react-query";
import { Link2, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import { call, errorMessage } from "../lib/api.ts";
import { Button } from "./ui/button.tsx";
import { CopyField } from "./ui/copy.tsx";
import { Dialog } from "./ui/dialog.tsx";
import { ErrorState, Loading } from "./ui/states.tsx";

type Pairing = OutputOf<typeof connectionsCreate>;

export function ConnectButton({ variant = "secondary" }: { readonly variant?: "primary" | "secondary" }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant={variant} onClick={() => setOpen(true)}>
        <Link2 />
        Connect T3 Code
      </Button>
      <ConnectDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

function ConnectDialog({ open, onOpenChange }: { readonly open: boolean; readonly onOpenChange: (open: boolean) => void }) {
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPairing(null);
    setError(null);
    call(connectionsCreate, {})
      .then((created) => {
        if (!cancelled) setPairing(created);
      })
      .catch((failure) => {
        if (!cancelled) setError(errorMessage(failure));
      });
    return () => {
      cancelled = true;
    };
  }, [open, attempt]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) void queryClient.invalidateQueries({ queryKey: [connectionsList.id] });
      }}
      title="Connect T3 Code"
      description="Pair one T3 Code app with berth. Do this once per device; every environment then shows up in it as projects."
      footer={<Button onClick={() => onOpenChange(false)}>Done</Button>}
    >
      {error ? (
        <ErrorState error={new Error(error)} onRetry={() => setAttempt((value) => value + 1)} />
      ) : !pairing ? (
        <Loading label="Making a pairing link" className="py-6" />
      ) : (
        <div className="grid grid-cols-1 gap-4">
          <div className="grid grid-cols-1 gap-1.5">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-[13px] font-medium">Hosted T3 Code</span>
              <a href={pairing.hostedUrl} target="_blank" rel="noreferrer" className="text-[12.5px] font-medium text-info hover:underline">
                Open app.t3.codes
              </a>
            </div>
            <CopyField value={pairing.hostedUrl} label="hosted link" />
            <p className="text-xs text-muted-foreground">Opens T3 Code in the browser, already pointed at this berth.</p>
          </div>
          <div className="grid grid-cols-1 gap-1.5">
            <span className="text-[13px] font-medium">Pairing link</span>
            <CopyField value={pairing.pairingUrl} label="pairing link" />
            <p className="text-xs text-muted-foreground">For the T3 Code desktop app: add a remote environment and paste this link.</p>
          </div>
          <div className="flex gap-2.5 rounded-lg bg-warning-soft px-3 py-2.5 text-[12.5px]">
            <TriangleAlert className="mt-px size-4 shrink-0 text-warning" />
            <p>
              Each link works once and signs that app in as you. It expires{" "}
              <span className="tabular-nums">{new Date(pairing.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</span>
              , and you won't see it again after you close this. Don't share it.
            </p>
          </div>
        </div>
      )}
    </Dialog>
  );
}
