export interface DiffLine {
  readonly kind: "same" | "added" | "removed";
  readonly text: string;
}

const MAX_CELLS = 4_000_000;
const linesOf = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n"));
const mark = (kind: DiffLine["kind"], lines: readonly string[]): DiffLine[] => lines.map((text) => ({ kind, text }));

export function diffLines(before: string, after: string): DiffLine[] {
  const old = linesOf(before);
  const next = linesOf(after);
  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start++;
  let end = 0;
  while (end < old.length - start && end < next.length - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end++;
  return [
    ...mark("same", old.slice(0, start)),
    ...changed(old.slice(start, old.length - end), next.slice(start, next.length - end)),
    ...mark("same", old.slice(old.length - end)),
  ];
}

function changed(removed: readonly string[], added: readonly string[]): DiffLine[] {
  if (removed.length * added.length > MAX_CELLS) return [...mark("removed", removed), ...mark("added", added)];
  const width = added.length + 1;
  const common = new Uint32Array((removed.length + 1) * width);
  for (let i = removed.length - 1; i >= 0; i--)
    for (let j = added.length - 1; j >= 0; j--)
      common[i * width + j] = removed[i] === added[j]
        ? common[(i + 1) * width + j + 1]! + 1
        : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!);
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < removed.length && j < added.length) {
    if (removed[i] === added[j]) {
      lines.push({ kind: "same", text: removed[i++]! });
      j++;
    } else if (common[(i + 1) * width + j]! >= common[i * width + j + 1]!) lines.push({ kind: "removed", text: removed[i++]! });
    else lines.push({ kind: "added", text: added[j++]! });
  }
  return [...lines, ...mark("removed", removed.slice(i)), ...mark("added", added.slice(j))];
}
