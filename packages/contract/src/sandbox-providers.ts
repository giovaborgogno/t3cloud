export const SANDBOX_PROVIDER_IDS = [
  "e2b", "daytona", "freestyle", "upstash", "vercel", "superserve", "tenki",
  "boxd", "agent37", "styne", "maritime", "instabox", "buddy", "docker",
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

export interface SandboxProviderInfo {
  readonly name: string;
  readonly website: string;
  readonly keyUrl: string | null;
  readonly credentials: readonly CredentialField[];
  readonly limits: SandboxSize;
  readonly sizes: readonly SandboxSize[] | null;
  readonly startsAt?: SandboxSize;
  readonly network: "wildcards" | "names" | "open";
  readonly preview: "private" | "public";
  readonly sleep: "memory" | "disk";
  readonly tested: boolean;
  readonly notes: readonly string[];
}

const key = (label: string, env: string): CredentialField => ({ name: "apiKey", label, env });

const sizes = (...list: readonly (readonly [cpus: number, memoryGb: number, diskGb: number])[]) =>
  list.map(([cpus, memoryGb, diskGb]) => ({ cpus, memoryGb, diskGb }));

const largest = (list: readonly SandboxSize[]) => list.at(-1)!;

const FREESTYLE = sizes([2, 4, 16], [4, 8, 32], [8, 16, 64], [16, 32, 128], [32, 64, 128]);
const UPSTASH = sizes([2, 4, 10], [4, 8, 20], [8, 16, 30]);
const VERCEL = sizes([2, 4, 64], [4, 8, 64], [8, 16, 64], [16, 32, 64], [32, 64, 64]);
const BOXD = sizes([1, 4, 100], [2, 8, 100], [4, 16, 100], [8, 32, 100]);
const AGENT37 = sizes([2, 4, 12], [4, 8, 20], [4, 16, 40], [4, 32, 80]);
const STYNE = sizes([2, 4, 51], [4, 8, 51], [8, 16, 111], [16, 32, 251]);
const BUDDY = sizes([2, 4, 50], [4, 8, 50], [8, 16, 50], [12, 24, 50]);

export const SANDBOX_PROVIDERS: Readonly<Record<SandboxProviderId, SandboxProviderInfo>> = {
  e2b: {
    name: "E2B",
    website: "https://e2b.dev",
    keyUrl: "https://e2b.dev/dashboard?tab=keys",
    credentials: [key("API key", "E2B_API_KEY")],
    limits: { cpus: 8, memoryGb: 8, diskGb: 25 },
    sizes: null,
    network: "wildcards",
    preview: "private",
    sleep: "memory",
    tested: true,
    notes: ["More than 8 GB of memory needs E2B's Pro plan."],
  },
  daytona: {
    name: "Daytona",
    website: "https://www.daytona.io",
    keyUrl: "https://app.daytona.io/dashboard/keys",
    credentials: [key("API key", "DAYTONA_API_KEY")],
    limits: { cpus: 4, memoryGb: 8, diskGb: 10 },
    sizes: null,
    network: "names",
    preview: "private",
    sleep: "disk",
    tested: true,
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
    limits: largest(FREESTYLE),
    sizes: FREESTYLE,
    network: "open",
    preview: "public",
    sleep: "memory",
    tested: true,
    notes: ["The free plan stops at 4 vCPUs and 8 GB of memory, and Hobby at 8 vCPUs and 16 GB."],
  },
  upstash: {
    name: "Upstash Box",
    website: "https://upstash.com/box",
    keyUrl: "https://console.upstash.com/box?tab=settings&section=api-keys",
    credentials: [key("Box API key", "UPSTASH_BOX_API_KEY")],
    limits: largest(UPSTASH),
    sizes: UPSTASH,
    network: "names",
    preview: "public",
    sleep: "disk",
    tested: true,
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
    limits: largest(VERCEL),
    sizes: VERCEL,
    network: "wildcards",
    preview: "public",
    sleep: "disk",
    tested: false,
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
    network: "wildcards",
    preview: "private",
    sleep: "memory",
    tested: true,
    notes: ["The free plan stops at 2 vCPUs, 4 GB of memory and 8 GB of disk, and Developer at 4 vCPUs and 16 GB."],
  },
  tenki: {
    name: "Luxor",
    website: "https://luxor.ai",
    keyUrl: "https://app.luxor.ai",
    credentials: [key("API key", "TENKI_API_KEY")],
    limits: { cpus: 16, memoryGb: 64, diskGb: 100 },
    sizes: null,
    network: "wildcards",
    preview: "public",
    sleep: "memory",
    tested: false,
    notes: ["Luxor was called Tenki before."],
  },
  boxd: {
    name: "boxd",
    website: "https://boxd.sh",
    keyUrl: "https://boxd.sh",
    credentials: [key("API key", "BOXD_API_KEY")],
    limits: largest(BOXD),
    sizes: BOXD,
    network: "wildcards",
    preview: "public",
    sleep: "memory",
    tested: false,
    notes: [],
  },
  agent37: {
    name: "Agent37",
    website: "https://www.agent37.com",
    keyUrl: "https://www.agent37.com/dashboard/cloud/api-keys",
    credentials: [key("API key", "AGENT37_API_KEY")],
    limits: largest(AGENT37),
    sizes: AGENT37,
    network: "open",
    preview: "private",
    sleep: "memory",
    tested: false,
    notes: [],
  },
  styne: {
    name: "Styne",
    website: "https://styne.ai",
    keyUrl: "https://app.styne.ai/keys",
    credentials: [key("API key", "STYNE_API_KEY")],
    limits: largest(STYNE),
    sizes: STYNE,
    network: "open",
    preview: "private",
    sleep: "memory",
    tested: false,
    notes: ["Starter and Pro stop at 8 vCPUs and 16 GB of memory."],
  },
  maritime: {
    name: "Maritime",
    website: "https://maritime.sh",
    keyUrl: "https://maritime.sh",
    credentials: [key("API key", "MARITIME_API_KEY")],
    limits: { cpus: 16, memoryGb: 64, diskGb: 100 },
    sizes: null,
    network: "open",
    preview: "private",
    sleep: "disk",
    tested: false,
    notes: ["The key needs the sandboxes scope.", "Maritime deletes a sandbox that runs for 24 hours. t3cloud moves that limit while the sandbox is in use, so keep t3cloud running."],
  },
  instabox: {
    name: "Instabox",
    website: "https://instabox.sh",
    keyUrl: "https://dashboard.instabox.sh/api-keys",
    credentials: [key("API key", "INSTABOX_API_KEY")],
    limits: { cpus: 32, memoryGb: 64, diskGb: 20 },
    sizes: sizes([2, 4, 20], [4, 8, 20], [8, 16, 20], [16, 32, 20], [32, 64, 20]),
    network: "open",
    preview: "public",
    sleep: "memory",
    tested: false,
    notes: ["Free stops at 4 vCPUs, Pro at 8, Builder at 16 and Team at 32. The key needs the images:write and images:delete scopes."],
  },
  buddy: {
    name: "Buddy",
    website: "https://buddy.works",
    keyUrl: "https://app.buddy.works/security",
    credentials: [
      key("Access token", "BUDDY_TOKEN"),
      { name: "workspace", label: "Workspace domain", env: "BUDDY_WORKSPACE" },
    ],
    limits: largest(BUDDY),
    sizes: BUDDY,
    network: "open",
    preview: "public",
    sleep: "disk",
    tested: false,
    notes: ["The token needs the Sandboxes scope."],
  },
  docker: {
    name: "Docker",
    website: "https://www.docker.com",
    keyUrl: null,
    credentials: [],
    limits: { cpus: 32, memoryGb: 64, diskGb: 100 },
    sizes: null,
    network: "open",
    preview: "private",
    sleep: "memory",
    tested: true,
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
