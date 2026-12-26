import { SANDBOX_PROVIDER_IDS, SANDBOX_PROVIDERS, type SandboxProviderId } from "@t3cloud/contract";
import type { GateEntry } from "./gate.ts";
import { SANDBOX_ROOT } from "./image.ts";
import { agent37 } from "./sdk/agent37.ts";
import { boat } from "./sdk/boat.ts";
import { bridge, type OpenSdk } from "./sdk/bridge.ts";
import { buddy } from "./sdk/buddy.ts";
import { daytona } from "./sdk/daytona.ts";
import { docker } from "./sdk/docker.ts";
import { e2b } from "./sdk/e2b.ts";
import { freestyle } from "./sdk/freestyle.ts";
import { instabox } from "./sdk/instabox.ts";
import { maritime } from "./sdk/maritime.ts";
import { styne } from "./sdk/styne.ts";
import { superserve } from "./sdk/superserve.ts";
import { tenki } from "./sdk/tenki.ts";
import { upstash } from "./sdk/upstash.ts";
import { vercel } from "./sdk/vercel.ts";

export const SDK_PROVIDERS: Readonly<Record<Exclude<SandboxProviderId, "e2b">, OpenSdk>> = {
  daytona, freestyle, upstash, vercel, superserve, tenki, agent37, styne, maritime, instabox, buddy, boat, docker,
};

const ROOTS_ON_THE_PAID_DISK: Partial<Record<SandboxProviderId, string>> = {
  agent37: "/home/node/t3cloud",
  instabox: "/data/t3cloud",
};

const entry = (id: SandboxProviderId): GateEntry => ({
  label: SANDBOX_PROVIDERS[id].name, root: ROOTS_ON_THE_PAID_DISK[id] ?? SANDBOX_ROOT, open: id === "e2b" ? e2b : bridge(id, SDK_PROVIDERS[id]),
});

export const SANDBOX_ENTRIES = Object.fromEntries(SANDBOX_PROVIDER_IDS.map((id) => [id, entry(id)])) as Record<SandboxProviderId, GateEntry>;
