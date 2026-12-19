import { Check, Copy, Globe, Monitor } from "lucide-react";
import { useEffect, useState } from "react";
import { desktopPairingUrl } from "../lib/pairing.ts";
import { Button, buttonVariants } from "./ui/button.tsx";
import { Input } from "./ui/input.tsx";

export function PairingActions({ pairingUrl, hostedUrl }: { pairingUrl: string; hostedUrl: string }) {
  const [copy, setCopy] = useState<"idle" | "copied" | "manual">("idle");

  useEffect(() => {
    if (copy !== "copied") return;
    const timer = setTimeout(() => setCopy("idle"), 1800);
    return () => clearTimeout(timer);
  }, [copy]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(pairingUrl);
      setCopy("copied");
    } catch {
      setCopy("manual");
    }
  }

  return (
    <div className="grid min-w-0 gap-2.5">
      <a href={desktopPairingUrl(pairingUrl)} rel="noreferrer"
        className={buttonVariants({ variant: "primary", className: "h-11 rounded-lg" })}>
        <Monitor /> Open T3 Code Desktop
      </a>
      <a href={hostedUrl} target="_blank" rel="noreferrer"
        className={buttonVariants({ className: "h-11 rounded-lg" })}>
        <Globe /> Open T3 Code in browser
      </a>
      {copy === "manual" ? (
        <Input autoFocus readOnly aria-label="Pairing link" value={pairingUrl} onFocus={(event) => event.currentTarget.select()} className="h-10 select-all font-mono" />
      ) : (
        <Button variant="ghost" className="h-10 justify-self-center" onClick={copyLink} aria-live="polite">
          {copy === "copied" ? <><Check /> Link copied</> : <><Copy /> Copy pairing link</>}
        </Button>
      )}
    </div>
  );
}
