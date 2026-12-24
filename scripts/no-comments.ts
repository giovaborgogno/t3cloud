import ts from "typescript";

const roots = ["apps", "packages", "scripts"];
const glob = new Bun.Glob("**/*.{ts,tsx}");
const offenders: string[] = [];

for (const root of roots) {
  for await (const file of glob.scan({ cwd: root, dot: false })) {
    if (file.includes("node_modules/") || file.includes("/dist/") || file.startsWith("dist/")) continue;
    const path = `${root}/${file}`;
    if (path === "apps/landing/next-env.d.ts") continue;
    const text = await Bun.file(path).text();
    const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const seen = new Set<number>();
    const record = (ranges: readonly ts.CommentRange[] | undefined) => {
      for (const range of ranges ?? []) {
        if (seen.has(range.pos)) continue;
        seen.add(range.pos);
        const line = text.slice(0, range.pos).split("\n").length;
        offenders.push(`${path}:${line}: ${text.slice(range.pos, range.end).slice(0, 60)}`);
      }
    };
    const visit = (node: ts.Node) => {
      record(ts.getLeadingCommentRanges(text, node.getFullStart()));
      record(ts.getTrailingCommentRanges(text, node.getEnd()));
      node.forEachChild(visit);
    };
    visit(source);
    record(ts.getLeadingCommentRanges(text, source.endOfFileToken.getFullStart()));
  }
}

if (offenders.length) {
  console.log("t3cloud's own code has no comments. Say it in a name, a type or a test:");
  for (const offender of offenders) console.log(`  ${offender}`);
  process.exit(1);
}
console.log("no comments");
