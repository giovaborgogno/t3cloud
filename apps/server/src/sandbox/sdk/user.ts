import { shellQuote } from "../shell-quote.ts";

export const SANDBOX_USER = "user";

const HOME = `/home/${SANDBOX_USER}`;
const KILL_GRACE_S = 2;

const within = (timeoutMs?: number) => (timeoutMs === undefined ? "" : `timeout -s KILL ${Math.ceil(timeoutMs / 1000) + KILL_GRACE_S} `);

export function asSandboxUser(command: string, timeoutMs?: number) {
  const login = `${within(timeoutMs)}bash -l -c ${shellQuote(`umask 022; cd ${HOME} 2>/dev/null || cd /\n${command}`)}`;
  return [
    `if [ "$(id -u)" = 0 ]; then exec setpriv --reuid=${SANDBOX_USER} --regid=${SANDBOX_USER} --init-groups --reset-env ${login}`,
    `elif [ "$(id -un)" = ${SANDBOX_USER} ]; then exec ${login}`,
    `else exec sudo -n -u ${SANDBOX_USER} -H ${login}; fi`,
  ].join("; ");
}

export function asRoot(command: string, timeoutMs?: number) {
  const login = `${within(timeoutMs)}bash -l -c ${shellQuote(`umask 022\n${command}`)}`;
  return `if [ "$(id -u)" = 0 ]; then exec env -u NPM_CONFIG_PREFIX HOME=/root USER=root ${login}; else exec sudo -n -H ${login}; fi`;
}

const NODE_VERSION = "v24.24.0";
const NODE_SUMS = {
  x64: "e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17",
  arm64: "1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31",
} as const;

export const PREPARE_BASE = [
  "set -e",
  "export DEBIAN_FRONTEND=noninteractive DEBCONF_NOWARNINGS=yes",
  "apt-get update",
  "apt-get install -y curl ca-certificates xz-utils sudo git procps util-linux",
  `id ${SANDBOX_USER} >/dev/null 2>&1 || useradd -m -s /bin/bash ${SANDBOX_USER}`,
  `home=$(getent passwd ${SANDBOX_USER} | cut -d: -f6)`,
  `if [ "$home" != ${HOME} ] && [ -d "$home" ] && [ ! -e ${HOME} ]; then ln -s "$home" ${HOME}; fi`,
  `mkdir -p ${HOME} && chown -R ${SANDBOX_USER}: ${HOME}`,
  'if [ "$(node -p "process.versions.node.split(\'.\')[0]" 2>/dev/null)" != 24 ]; then',
  `case "$(uname -m)" in x86_64) arch=x64 sum=${NODE_SUMS.x64} ;; aarch64|arm64) arch=arm64 sum=${NODE_SUMS.arm64} ;; *) echo "No Node.js build for $(uname -m)" >&2; exit 1 ;; esac`,
  `curl -fsSL --retry 3 "https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-linux-$arch.tar.xz" -o /tmp/node.tar.xz`,
  'echo "$sum  /tmp/node.tar.xz" | sha256sum -c -',
  "rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack",
  "tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 --no-same-owner",
  "rm /tmp/node.tar.xz",
  "hash -r",
  "fi",
  "echo 'export PATH=/usr/local/sbin:/usr/local/bin:$PATH' > /etc/profile.d/zz-t3cloud.sh",
  'for tool in t3 claude codex opencode; do rm -f "/usr/local/bin/$tool" "$(npm prefix -g)/bin/$tool"; done',
  "node --version",
].join("\n");
