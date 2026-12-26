import type { ExecOptions, SandboxAccount, SandboxProvider } from "./provider.ts";
import { SandboxCommandFailed } from "./provider.ts";
import { shellQuote } from "./shell-quote.ts";

export async function execOk(
  provider: SandboxProvider,
  account: SandboxAccount,
  ref: string,
  label: string,
  command: string,
  options?: ExecOptions,
) {
  const result = await provider.exec(account, ref, command, options);
  if (result.exitCode) throw new SandboxCommandFailed(label, result);
  return result.stdout;
}

export async function installScripts(
  provider: SandboxProvider,
  account: SandboxAccount,
  ref: string,
  dir: string,
  scripts: Record<string, string>,
) {
  await execOk(provider, account, ref, "prepare " + dir, "mkdir -p -m 700 " + shellQuote(dir));
  await Promise.all(Object.entries(scripts).map(([name, body]) => provider.writeFile(account, ref, `${dir}/${name}`, body)));
  const names = Object.keys(scripts).map(shellQuote).join(" ");
  if (names) await execOk(provider, account, ref, "install scripts in " + dir, `cd ${shellQuote(dir)} && chmod 700 ${names}`);
}

export async function replaceSecretFile(
  provider: SandboxProvider,
  account: SandboxAccount,
  ref: string,
  path: string,
  content: string,
) {
  const next = path + ".next";
  await provider.writeFile(account, ref, next, content);
  await execOk(provider, account, ref, "write " + path, `chmod 600 ${shellQuote(next)} && mv ${shellQuote(next)} ${shellQuote(path)}`);
}

export const launcherProfile = (dir: string, binaries: readonly string[]) =>
  binaries.map((name) => `export T3CLOUD_${name.toUpperCase()}="$(command -v ${name})"\n`).join("") +
  `export PATH=${shellQuote(dir)}:"$PATH"\n`;
