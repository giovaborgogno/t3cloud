import { posix } from "node:path";
import type { SandboxSystem } from "@t3cloud/contract";
import type { SandboxImage, SandboxResources } from "./sdk/adapter.ts";
import { SANDBOX_USER } from "./sdk/user.ts";

export const SANDBOX_ROOT = "/t3cloud";

const RECIPE_VERSION = 4;

const installGitHubCli = [
  "arch=$(dpkg --print-architecture)",
  'case "$arch" in amd64) sum=698c8d88cc19cc92bfe96bad58d10b2a5b274c52433d6dc57799c81f6139d5fc ;; arm64) sum=33ccd2ad7ce639c927e1cb209e36555b0e1fbb89f7a38239c0568040ec758612 ;; *) exit 1 ;; esac',
  'curl -fsSL --retry 3 "https://github.com/cli/cli/releases/download/v2.100.0/gh_2.100.0_linux_${arch}.deb" -o /tmp/gh.deb',
  'echo "$sum  /tmp/gh.deb" | sha256sum -c -',
  "dpkg -i /tmp/gh.deb",
  "rm /tmp/gh.deb",
  "gh --version",
].join(" && ");

export function imageName(base: string, resources: SandboxResources, system: SandboxSystem = "linux") {
  const size = `${resources.cpus}cpu-${resources.memoryGb}gb-${resources.diskGb}gbdisk`;
  return `${base}-r${RECIPE_VERSION}-${size}${system === "t3os" ? "-t3os" : ""}`;
}

export function kindOfImage(name: string) {
  const [, size, system = ""] = /-r\d+(-\d+cpu-\d+gb-\d+gbdisk)(-t3os)?$/.exec(name) ?? [];
  return size ? size + system : null;
}

const HOMES = ["/root", `/home/${SANDBOX_USER}`];

function rootStep(root: string) {
  const make = `mkdir -p ${root} && chmod 777 ${root}`;
  const disk = posix.dirname(root);
  if (disk === "/") return make;
  const homes = `${root}-homes`;
  const move = `for home in ${HOMES.join(" ")}; do [ -L $home ] || { mv $home ${homes}$home && ln -s ${homes}$home $home; } || exit 1; done`;
  return `${make} && chmod a+x ${disk} && mkdir -p ${homes}/home && ${move}`;
}

export function sandboxImage(base: string, t3Version: string, resources: SandboxResources, system: SandboxSystem = "linux", root = SANDBOX_ROOT): SandboxImage {
  const asRoot = (command: string) => ({ command, root: true });
  return {
    name: imageName(base, resources, system),
    from: "node:24",
    system,
    resources,
    steps: [
      asRoot(
        "apt-get update && DEBIAN_FRONTEND=noninteractive DEBCONF_NOWARNINGS=yes apt-get install -y git curl ca-certificates procps ripgrep sudo",
      ),
      asRoot(installGitHubCli),
      asRoot("echo 'user ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/t3cloud-user && chmod 440 /etc/sudoers.d/t3cloud-user"),
      asRoot(`npm install -g t3@${t3Version} @anthropic-ai/claude-code @openai/codex opencode-ai`),
      asRoot(rootStep(root)),
      { command: "t3 --version", root: false },
    ],
  };
}
