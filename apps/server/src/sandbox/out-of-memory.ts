const T3_LIMITS_AGENTS = [
  '[ -n "${XDG_RUNTIME_DIR:-}" ]',
  "command -v systemd-run >/dev/null",
  "systemctl --user show-environment >/dev/null 2>&1",
].join(" && ");

export const KILL_RATHER_THAN_STALL_AGENTS =
  `if ${T3_LIMITS_AGENTS}; then sudo -n timeout 30 swapoff -a || echo "t3cloud could not turn swap off, so agents stall when they run out of memory"; fi`;
