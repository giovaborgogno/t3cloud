import { SANDBOX_PROVIDERS, type SandboxProviderId } from "@t3cloud/contract";
import type { GateEntry } from "./gate.ts";
import { SANDBOX_ROOT } from "./image.ts";
import { agent37 } from "./sdk/agent37.ts";
import { boxd } from "./sdk/boxd.ts";
import { bridge, type SdkDefinition } from "./sdk/bridge.ts";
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

const root = () => SANDBOX_ROOT;

export const SDK_DEFINITIONS: Readonly<Record<Exclude<SandboxProviderId, "e2b">, SdkDefinition>> = {
  daytona, freestyle, upstash, vercel, superserve, tenki, boxd, agent37, styne, maritime, instabox, buddy, docker,
};

const bridged = (id: keyof typeof SDK_DEFINITIONS): GateEntry => ({
  label: SDK_DEFINITIONS[id].label, root, open: bridge(SDK_DEFINITIONS[id]),
});

export const SANDBOX_ENTRIES: Readonly<Record<SandboxProviderId, GateEntry>> = {
  e2b: { label: SANDBOX_PROVIDERS.e2b.name, root, open: e2b },
  daytona: bridged("daytona"),
  freestyle: bridged("freestyle"),
  upstash: bridged("upstash"),
  vercel: bridged("vercel"),
  superserve: bridged("superserve"),
  tenki: bridged("tenki"),
  boxd: bridged("boxd"),
  agent37: bridged("agent37"),
  styne: bridged("styne"),
  maritime: bridged("maritime"),
  instabox: bridged("instabox"),
  buddy: bridged("buddy"),
  docker: bridged("docker"),
};
