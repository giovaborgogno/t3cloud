import { useMemo } from "react";
import { PairingActions } from "../components/pairing-actions.tsx";
import { AuthLayout } from "./auth-layout.tsx";

export function PairPage() {
  const token = useMemo(() => new URLSearchParams(window.location.hash.slice(1)).get("token"), []);
  const host = window.location.origin;
  const hosted = token
    ? `https://app.t3.codes/pair?host=${encodeURIComponent(host)}&label=berth#token=${encodeURIComponent(token)}`
    : null;

  return (
    <AuthLayout title="Connect T3 Code" description="Pair once per device to access all your environments.">
      {token && hosted ? (
        <PairingActions hostedUrl={hosted} pairingUrl={window.location.href} />
      ) : (
        <p className="rounded-lg bg-muted px-3.5 py-3 text-center text-[13px] text-muted-foreground">
          This link has no pairing token. Make a new one in berth with Connect T3 Code.
        </p>
      )}
    </AuthLayout>
  );
}
