import type { SandboxSystem } from "./schemas.ts";

export const SANDBOX_PROVIDER_IDS = [
  "e2b", "daytona", "freestyle", "upstash", "vercel", "superserve", "tenki",
  "agent37", "styne", "maritime", "instabox", "buddy", "boat", "docker",
] as const;

export type SandboxProviderId = (typeof SANDBOX_PROVIDER_IDS)[number];

export const CREDENTIAL_NAMES = ["apiKey", "teamId", "projectId", "workspace"] as const;

export type CredentialName = (typeof CREDENTIAL_NAMES)[number];

export interface SandboxSize {
  readonly cpus: number;
  readonly memoryGb: number;
  readonly diskGb: number;
}

export interface CredentialField {
  readonly name: CredentialName;
  readonly label: string;
  readonly env: string;
}

export interface SandboxRate {
  readonly vcpuHour: number;
  readonly memoryGbHour: number;
  readonly diskGbHour: number;
}

export interface SandboxPrice extends SandboxRate {
  readonly source: string;
  readonly checked: string;
}

export interface SandboxProviderInfo {
  readonly name: string;
  readonly website: string;
  readonly keyUrl: string | null;
  readonly credentials: readonly CredentialField[];
  readonly limits: SandboxSize;
  readonly sizes: readonly SandboxSize[] | null;
  readonly startsAt?: SandboxSize;
  readonly systems: readonly SandboxSystem[];
  readonly network: "wildcards" | "names" | "open";
  readonly preview: "private" | "public";
  readonly sleep: "memory" | "disk";
  readonly tested: boolean;
  readonly price: SandboxPrice | null;
  readonly operatorOnly?: true;
  readonly notes: readonly string[];
}

const key = (label: string, env: string): CredentialField => ({ name: "apiKey", label, env });

const PRICES_CHECKED = "2026-12-26";

const listPrice = (source: string, vcpuHour: number, memoryGbHour: number, diskGbHour = 0): SandboxPrice =>
  ({ vcpuHour, memoryGbHour, diskGbHour, source, checked: PRICES_CHECKED });

const fixed = (...list: readonly (readonly [cpus: number, memoryGb: number, ...disksGb: number[]])[]) => {
  const sizes = list.flatMap(([cpus, memoryGb, ...disksGb]) => disksGb.map((diskGb) => ({ cpus, memoryGb, diskGb })));
  return { sizes, limits: sizes.at(-1)! };
};

export const SANDBOX_PROVIDERS: Readonly<Record<SandboxProviderId, SandboxProviderInfo>> = {
  e2b: {
    name: "E2B",
    website: "https://e2b.dev",
    keyUrl: "https://e2b.dev/dashboard?tab=keys",
    credentials: [key("API key", "E2B_API_KEY")],
    limits: { cpus: 8, memoryGb: 8, diskGb: 25 },
    sizes: null,
    systems: ["linux"],
    network: "wildcards",
    preview: "private",
    sleep: "memory",
    tested: true,
    price: listPrice("https://e2b.dev/pricing", 0.0504, 0.0162),
    notes: ["More than 8 GB of memory needs E2B's Pro plan."],
  },
  daytona: {
    name: "Daytona",
    website: "https://www.daytona.io",
    keyUrl: "https://app.daytona.io/dashboard/keys",
    credentials: [key("API key", "DAYTONA_API_KEY")],
    limits: { cpus: 4, memoryGb: 8, diskGb: 10 },
    sizes: null,
    systems: ["linux"],
    network: "names",
    preview: "private",
    sleep: "disk",
    tested: true,
    price: listPrice("https://www.daytona.io/pricing", 0.0504, 0.0162, 0.000108),
    notes: [
      "The key needs the sandboxes and snapshots permissions, and read:limits to show your real limits.",
      "Limiting the internet to some hosts needs Daytona's Tier 3 or higher.",
    ],
  },
  freestyle: {
    name: "Freestyle",
    website: "https://www.freestyle.sh",
    keyUrl: "https://dash.freestyle.sh",
    credentials: [key("API key", "FREESTYLE_API_KEY")],
    ...fixed([2, 4, 16, 32, 64], [4, 8, 32, 64, 128], [4, 16, 32, 64, 128], [8, 16, 64, 128, 256], [16, 32, 128, 256], [32, 64, 128, 256]),
    startsAt: { cpus: 4, memoryGb: 8, diskGb: 32 },
    systems: ["linux"],
    network: "open",
    preview: "public",
    sleep: "memory",
    tested: true,
    price: listPrice("https://www.freestyle.sh/pricing", 0.04032, 0.0129, 0.000086),
    notes: ["The free plan stops at 4 vCPUs, 8 GB of memory and 32 GB of disk, and Hobby at 8 vCPUs, 16 GB and 64 GB."],
  },
  upstash: {
    name: "Upstash Box",
    website: "https://upstash.com/box",
    keyUrl: "https://console.upstash.com/box?tab=settings&section=api-keys",
    credentials: [key("Box API key", "UPSTASH_BOX_API_KEY")],
    ...fixed([2, 4, 10], [4, 8, 20], [8, 16, 30]),
    systems: ["linux"],
    network: "names",
    preview: "public",
    sleep: "disk",
    tested: true,
    price: null,
    notes: [],
  },
  vercel: {
    name: "Vercel Sandbox",
    website: "https://vercel.com/sandbox",
    keyUrl: "https://vercel.com/account/settings/tokens",
    credentials: [
      key("Access token", "VERCEL_TOKEN"),
      { name: "teamId", label: "Team ID", env: "VERCEL_TEAM_ID" },
      { name: "projectId", label: "Project ID", env: "VERCEL_PROJECT_ID" },
    ],
    ...fixed([2, 4, 64], [4, 8, 64], [8, 16, 64], [16, 32, 64], [32, 64, 64]),
    startsAt: { cpus: 4, memoryGb: 8, diskGb: 64 },
    systems: ["linux"],
    network: "wildcards",
    preview: "public",
    sleep: "disk",
    tested: true,
    price: null,
    notes: ["Hobby stops at 4 vCPUs and 45 minutes per run, and Pro at 8 vCPUs and 24 hours. A longer run restarts from its disk."],
  },
  superserve: {
    name: "Superserve",
    website: "https://www.superserve.ai",
    keyUrl: "https://console.superserve.ai/api-keys",
    credentials: [key("API key", "SUPERSERVE_API_KEY")],
    limits: { cpus: 16, memoryGb: 64, diskGb: 100 },
    sizes: null,
    startsAt: { cpus: 2, memoryGb: 4, diskGb: 5 },
    systems: ["linux"],
    network: "wildcards",
    preview: "private",
    sleep: "memory",
    tested: true,
    price: listPrice("https://www.superserve.ai/pricing", 0.0504, 0.0162),
    notes: ["The free plan stops at 2 vCPUs, 4 GB of memory and 8 GB of disk, and Developer at 4 vCPUs and 16 GB."],
  },
  tenki: {
    name: "Luxor",
    website: "https://luxor.ai",
    keyUrl: "https://app.luxor.ai",
    credentials: [key("API key", "TENKI_API_KEY")],
    limits: { cpus: 16, memoryGb: 64, diskGb: 100 },
    sizes: null,
    systems: ["linux"],
    network: "wildcards",
    preview: "public",
    sleep: "memory",
    tested: false,
    price: listPrice("https://luxor.ai/pricing", 0.0504, 0.0162, 0.000108),
    notes: ["Luxor was called Tenki before.", "Luxor pauses a sandbox an hour after t3cloud stops looking after it, and deletes a paused one when your workspace's pause retention ends."],
  },
  agent37: {
    name: "Agent37",
    website: "https://www.agent37.com",
    keyUrl: "https://www.agent37.com/dashboard/cloud/api-keys",
    credentials: [key("API key", "AGENT37_API_KEY")],
    ...fixed([2, 4, 20, 30, 50], [4, 8, 20, 30, 50, 100], [4, 16, 20, 30, 50, 100], [4, 32, 30, 50, 100], [8, 32, 30, 50, 100], [8, 64, 50, 100]),
    systems: ["linux"],
    network: "open",
    preview: "private",
    sleep: "memory",
    tested: true,
    price: listPrice("https://www.agent37.com/pricing", 0.00275, 0.0024, 0.00011),
    notes: ["Before the first top-up, Agent37 runs up to 32 GB of memory at once across all your sandboxes."],
  },
  styne: {
    name: "Styne",
    website: "https://styne.ai",
    keyUrl: "https://app.styne.ai/keys",
    credentials: [key("API key", "STYNE_API_KEY")],
    ...fixed([2, 4, 51], [4, 8, 51], [8, 16, 111], [16, 32, 251]),
    systems: ["linux"],
    network: "open",
    preview: "private",
    sleep: "memory",
    tested: false,
    price: listPrice("https://styne.ai/pricing", 0.008, 0),
    notes: ["Starter and Pro stop at 8 vCPUs and 16 GB of memory."],
  },
  maritime: {
    name: "Maritime",
    website: "https://maritime.sh",
    keyUrl: "https://maritime.sh",
    credentials: [key("API key", "MARITIME_API_KEY")],
    limits: { cpus: 16, memoryGb: 64, diskGb: 100 },
    sizes: null,
    systems: ["linux"],
    network: "open",
    preview: "private",
    sleep: "disk",
    tested: false,
    price: listPrice("https://maritime.sh/pricing", 0.0055, 0.00275),
    notes: ["The key needs the sandboxes scope.", "Maritime deletes a sandbox that runs for 24 hours. t3cloud moves that limit while the sandbox is in use, so keep t3cloud running."],
  },
  instabox: {
    name: "Instabox",
    website: "https://instabox.sh",
    keyUrl: "https://dashboard.instabox.sh/api-keys",
    credentials: [key("API key", "INSTABOX_API_KEY")],
    ...fixed(
      [2, 4, 20, 30, 50, 100, 200], [4, 8, 20, 30, 50, 100, 200], [8, 16, 20, 30, 50, 100, 200],
      [16, 32, 20, 30, 50, 100, 200], [32, 64, 20, 30, 50, 100, 200],
    ),
    systems: ["linux", "t3os"],
    network: "open",
    preview: "public",
    sleep: "memory",
    tested: true,
    price: listPrice("https://instabox.sh/pricing", 0.004, 0.00225, 0.00011),
    notes: ["Free only runs 4 vCPUs with 8 GB of memory and 20 GB of disk. Pro stops at 8 vCPUs, Builder at 16 and Team at 32. The key needs the images:read, images:write and images:delete scopes."],
  },
  buddy: {
    name: "Buddy",
    website: "https://buddy.works",
    keyUrl: "https://app.buddy.works/security",
    credentials: [
      key("Access token", "BUDDY_TOKEN"),
      { name: "workspace", label: "Workspace domain", env: "BUDDY_WORKSPACE" },
    ],
    ...fixed([2, 4, 50], [4, 8, 50], [8, 16, 50], [12, 24, 50]),
    systems: ["linux"],
    network: "open",
    preview: "public",
    sleep: "disk",
    tested: false,
    price: listPrice("https://buddy.works/pricing", 0.0144, 0.0144, 0.00011),
    notes: ["The token needs the Sandboxes scope."],
  },
  boat: {
    name: "Boat",
    website: "https://boat.dev",
    keyUrl: "https://boat.dev/dashboard?tab=api-keys",
    credentials: [key("API key", "BOAT_API_KEY")],
    ...fixed([2, 4, 51], [4, 8, 51], [8, 16, 111], [16, 32, 251]),
    systems: ["linux"],
    network: "open",
    preview: "private",
    sleep: "disk",
    tested: false,
    price: listPrice("https://docs.boat.dev/pricing.md", 0.009, 0),
    notes: [
      "New Boat accounts need the $100 plan or higher, because the smaller one can't save snapshots. 16 vCPUs need the $250 plan, and cost $0.20 an hour instead of the $0.144 t3cloud estimates.",
      "The key needs the ci preset, and stops working after 30 days unless you give it a longer life.",
      "Boat keeps the disk of a sleeping thread for at least 14 days, and may delete it after that.",
      "What a setup script leaves in /tmp, /var/tmp, /var/cache or ~/.cache is not saved.",
    ],
  },
  docker: {
    name: "Docker",
    website: "https://www.docker.com",
    keyUrl: null,
    credentials: [],
    limits: { cpus: 32, memoryGb: 64, diskGb: 100 },
    sizes: null,
    systems: ["linux"],
    network: "open",
    preview: "private",
    sleep: "memory",
    tested: true,
    price: null,
    operatorOnly: true,
    notes: ["Sandboxes run on the machine that runs t3cloud and share its disk."],
  },
};

export const isSandboxProviderId = (value: string): value is SandboxProviderId => (SANDBOX_PROVIDER_IDS as readonly string[]).includes(value);

export function networkProblem(
  provider: SandboxProviderId,
  network: { readonly mode: "full" | "limited"; readonly hosts: readonly string[] },
) {
  if (network.mode === "full") return null;
  const { name, network: support } = SANDBOX_PROVIDERS[provider];
  if (support === "open")
    return `${name} cannot limit which hosts a sandbox reaches. Give the environment full internet access, or use another sandbox provider.`;
  const wildcard = support === "names" ? network.hosts.find((host) => host.includes("*")) : undefined;
  return wildcard ? `${name} only allows exact host names, not ${wildcard}.` : null;
}

export function systemProblem(provider: SandboxProviderId, system: SandboxSystem) {
  const { name, systems } = SANDBOX_PROVIDERS[provider];
  if (systems.includes(system)) return null;
  const others = Object.values(SANDBOX_PROVIDERS).filter((other) => !other.operatorOnly && other.systems.includes(system));
  return `${name} cannot run ${system}. Use ${new Intl.ListFormat("en", { type: "disjunction" }).format(others.map((other) => other.name))} for this environment.`;
}
