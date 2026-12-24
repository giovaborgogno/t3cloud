import { isLoopback } from "@t3cloud/contract";
import { QRCodeSVG } from "qrcode.react";

export function PhonePairing({ host, hostedUrl }: { readonly host: string; readonly hostedUrl: string }) {
  if (isLoopback(host))
    return (
      <p className="border-t pt-4 text-center text-[13px] text-muted-foreground">
        To connect a phone, open t3cloud at an address the phone can reach. This one only works on this computer.
      </p>
    );
  return (
    <div className="flex items-center gap-4 border-t pt-4">
      <div className="shrink-0 rounded-lg bg-white p-2">
        <QRCodeSVG value={hostedUrl} size={128} level="M" marginSize={1} title="Pairing link for your phone" />
      </div>
      <div className="grid gap-1">
        <p className="text-sm font-medium">Connect your phone</p>
        <p className="text-[13px] text-muted-foreground">
          In T3 Code on your phone, add an environment and scan this code. Without the app, scan it with the camera.
        </p>
      </div>
    </div>
  );
}
