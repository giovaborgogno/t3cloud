import { expect, test } from "bun:test";
import { desktopPairingUrl } from "../src/lib/pairing.ts";

test("T3 Desktop receives the complete pairing URL, including the one-time token, as one parameter", () => {
  for (const host of ["https://t3cloud.example.com", "http://localhost:8787"]) {
    const link = host + "/pair?label=My%20T3Cloud#token=one%2Btwo&other=value";
    const desktop = new URL(desktopPairingUrl(link));
    expect(desktop.protocol).toBe("t3code:");
    expect(desktop.host).toBe("pair");
    expect(desktop.pathname).toBe("");
    expect([...desktop.searchParams]).toEqual([["pairingUrl", link]]);
    expect(desktop.hash).toBe("");
  }
});
