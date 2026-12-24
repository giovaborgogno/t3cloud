import { connectionsCreate, connectionsList, type OutputOf } from "@t3cloud/contract";
import { useQueryClient } from "@tanstack/react-query";
import { Link2 } from "lucide-react";
import { useEffect, useState } from "react";
import { call, useOp } from "../lib/api.ts";
import { hasPairedApp } from "../lib/connections.ts";
import { Button } from "./ui/button.tsx";
import { PairingActions } from "./pairing-actions.tsx";
import { PhonePairing } from "./phone-pairing.tsx";
import { Dialog } from "./ui/dialog.tsx";
import { ErrorState, Loading } from "./ui/states.tsx";

type Pairing = OutputOf<typeof connectionsCreate>;

export function ConnectButton({ variant = "secondary", className }: { readonly className?: string; readonly variant?: "primary" | "secondary" }) {
  const [open, setOpen] = useState(false);
  const connections = useOp(connectionsList, {}, { refetchInterval: open ? 2500 : false });
  return (
    <>
      <Button variant={variant} className={className} onClick={() => setOpen(true)}>
        <Link2 />
        {connections.data && hasPairedApp(connections.data) ? "Pair another device" : "Connect T3 Code"}
      </Button>
      <ConnectDialog open={open} onOpenChange={setOpen} />
    </>
  );
}

function ConnectDialog({ open, onOpenChange }: { readonly open: boolean; readonly onOpenChange: (open: boolean) => void }) {
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [error, setError] = useState<unknown>(null);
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
        if (!cancelled) setError(failure);
      });
    return () => {
      cancelled = true;
    };
  }, [open, attempt]);

  function changeOpen(next: boolean) {
    onOpenChange(next);
    if (!next) void queryClient.invalidateQueries({ queryKey: [connectionsList.id] });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={changeOpen}
      title="Connect T3 Code"
      description="Pair once per device to access all your environments."
    >
      {error ? (
        <ErrorState error={error} onRetry={() => setAttempt((value) => value + 1)} />
      ) : !pairing ? (
        <Loading label="Making a pairing link" className="py-6" />
      ) : (
        <div className="grid gap-4">
          <PairingActions pairingUrl={pairing.pairingUrl} hostedUrl={pairing.hostedUrl} />
          <PhonePairing host={pairing.host} hostedUrl={pairing.hostedUrl} />
        </div>
      )}
    </Dialog>
  );
}
