export interface RestFile {
  readonly filename: string;
  readonly previous_filename?: string;
  readonly status: string;
  readonly additions: number;
  readonly deletions: number;
  readonly changes: number;
  readonly patch?: string;
}

const ESCAPES: Record<string, string> = { "\t": "\\t", "\n": "\\n", "\r": "\\r", '"': '\\"', "\\": "\\\\" };

const quotePath = (path: string) => (/[\t\n\r"\\]/.test(path) ? `"${path.replace(/[\t\n\r"\\]/g, (char) => ESCAPES[char]!)}"` : path);

function filePatch(file: RestFile) {
  const from = file.previous_filename ?? file.filename;
  const added = file.status === "added";
  const removed = file.status === "removed";
  const before = quotePath(`a/${from}`);
  const after = quotePath(`b/${file.filename}`);
  const action = file.status === "copied" ? "copy" : "rename";
  const lines = [
    `diff --git ${before} ${after}`,
    ...(added ? ["new file mode 100644"] : removed ? ["deleted file mode 100644"] : []),
    ...(from === file.filename ? [] : [
      `similarity index ${file.changes ? 0 : 100}%`, `${action} from ${quotePath(from)}`, `${action} to ${quotePath(file.filename)}`,
    ]),
    ...(file.patch ? [`--- ${added ? "/dev/null" : before}`, `+++ ${removed ? "/dev/null" : after}`, file.patch.replace(/\n$/, "")] : []),
  ];
  return `${lines.join("\n")}\n`;
}

export function filesPatch(files: readonly RestFile[]) {
  return {
    patch: files.map(filePatch).join(""),
    omitted: files.filter((file) => !file.patch && file.changes > 0).map((file) => ({ path: file.filename, additions: file.additions, deletions: file.deletions })),
  };
}
