import { dirname } from "node:path/posix";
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

export interface PlacedFile {
  readonly path: string;
  readonly content: string;
  readonly mode: number;
}

export interface Placement {
  readonly folders?: readonly string[];
  readonly files: readonly PlacedFile[];
  readonly then?: string;
}

const PLACE_MS = 60_000;

export async function placeFiles(
  provider: SandboxProvider,
  account: SandboxAccount,
  ref: string,
  label: string,
  { folders = [], files, then }: Placement,
) {
  const staged = files.map((file) => ({ ...file, next: `${file.path}.next` }));
  const makeFolders = folders.length ? [`mkdir -p -m 700 ${folders.map(shellQuote).join(" ")}`] : [];
  const settle = [
    ...staged.map(({ path, next, mode }) => `chmod ${mode.toString(8)} ${shellQuote(next)} && mv -f ${shellQuote(next)} ${shellQuote(path)}`),
    ...(then ? [`{ ${then}\n}`] : []),
  ];
  const run = async (steps: readonly string[], stdin?: string) => {
    if (steps.length) await execOk(provider, account, ref, label, steps.join(" && "), { timeoutMs: PLACE_MS, ...(stdin ? { stdin } : {}) });
  };
  const stdin = staged.map(({ content }) => `${Buffer.from(content).toString("base64")}\n`).join("");
  if (stdin.length <= provider.inputChars(account)) {
    const receive = staged.map(({ next }) => `IFS= read -r line && printf %s "$line" | (umask 077 && base64 -d >${shellQuote(next)})`);
    return run([...makeFolders, ...receive, ...settle], stdin);
  }
  await run(makeFolders);
  await Promise.all(staged.map(({ next, content }) => provider.writeFile(account, ref, next, content)));
  await run(settle);
}

const scriptFiles = (dir: string, scripts: Record<string, string>) =>
  Object.entries(scripts).map(([name, content]) => ({ path: `${dir}/${name}`, content, mode: 0o700 }));

export const installScripts = (
  provider: SandboxProvider, account: SandboxAccount, ref: string, dir: string, scripts: Record<string, string>,
  { files = [], then }: Partial<Placement> = {},
) => placeFiles(provider, account, ref, "install scripts in " + dir, { folders: [dir], files: [...scriptFiles(dir, scripts), ...files], ...(then ? { then } : {}) });

export const replaceSecretFile = (provider: SandboxProvider, account: SandboxAccount, ref: string, path: string, content: string) =>
  placeFiles(provider, account, ref, "write " + path, { folders: [dirname(path)], files: [{ path, content, mode: 0o600 }] });

export const launcherProfile = (dir: string, binaries: readonly string[]) =>
  binaries.map((name) => `export T3CLOUD_${name.toUpperCase()}="$(command -v ${name})"\n`).join("") +
  `export PATH=${shellQuote(dir)}:"$PATH"\n`;
