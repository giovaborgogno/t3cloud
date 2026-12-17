import { Sandbox, Secret } from "e2b";

const template = process.env.BERTH_E2B_TEMPLATE ?? "berth-sandbox";
const name = `berth-spike-${Date.now()}`;
const real = `real-${crypto.randomUUID()}`;
const made: string[] = [];
const report = (label: string, pass: boolean, detail = "") =>
  console.log(`${pass ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
const run = (sandbox: Sandbox, command: string) =>
  sandbox.commands.run(command, { timeoutMs: 60_000 }).then(
    (result) => result.stdout.trim(),
    (error) => `ERR ${String(error.stdout ?? error.message ?? error).slice(0, 160)}`,
  );

let secretId: string | undefined;
let snapshotId: string | undefined;
try {
  const secret = await Secret.create(name, real, { randomizedPlaceholder: true }).catch((error) => {
    report("secrets available", false, String(error).slice(0, 200));
    return undefined;
  });
  if (secret) {
    secretId = secret.secretId;
    const placeholder = secret.placeholder!;
    report("secret created with placeholder", Boolean(placeholder));
    const sandbox = await Sandbox.create(template, {
      timeoutMs: 300_000,
      envs: { SPIKE_TOKEN: placeholder },
      network: {
        allowOut: ["httpbin.org", "github.com"],
        denyOut: ({ allTraffic }) => [allTraffic],
        rules: {
          "httpbin.org": [{ transform: { headers: { Authorization: `Bearer ${placeholder}` } } }],
        },
      },
    });
    made.push(sandbox.sandboxId);
    const inside = await run(sandbox, "echo $SPIKE_TOKEN");
    report("sandbox env holds only the placeholder", inside === placeholder && !inside.includes(real));
    const echoed = await run(
      sandbox,
      'curl -s --max-time 20 https://httpbin.org/headers -H "Authorization: Bearer $SPIKE_TOKEN"',
    );
    report("egress request carries the real value", echoed.includes(real), echoed.slice(0, 120).replace(real, "<real>"));
    const blocked = await run(sandbox, "curl -s -o /dev/null -w '%{http_code}' --max-time 10 https://example.com || echo blocked");
    report("host outside the allowlist is blocked", !blocked.startsWith("200"), blocked.slice(0, 60));
    const allowed = await run(sandbox, "curl -s -o /dev/null -w '%{http_code}' --max-time 15 https://github.com");
    report("allowed host answers", allowed === "200", allowed.slice(0, 60));
    await run(sandbox, "nohup python3 -m http.server 3773 >/dev/null 2>&1 & sleep 1; echo ok");
    const inbound = await fetch(`https://3773-${sandbox.sandboxId}.e2b.app/`).then((r) => r.status, () => 0);
    report("hub still reaches the sandbox with an allowlist", inbound === 200, String(inbound));
  }

  const base = await Sandbox.create(template, { timeoutMs: 300_000 });
  made.push(base.sandboxId);
  await run(base, "mkdir -p /berth/work && cd /berth/work && echo built > artifact.txt && npm init -y >/dev/null && npm install --silent left-pad >/dev/null 2>&1; ls node_modules | head -3");
  const started = Date.now();
  const snapshot = await base.createSnapshot({ mode: "filesystem" } as any).catch(async (error) => {
    console.log(`filesystem snapshot refused: ${String(error).slice(0, 160)}`);
    return base.createSnapshot();
  });
  snapshotId = snapshot.snapshotId;
  report("snapshot created", true, `${Date.now() - started} ms`);
  const bootStarted = Date.now();
  const copy = await Sandbox.create(snapshot.snapshotId, { timeoutMs: 300_000 });
  made.push(copy.sandboxId);
  const boot = Date.now() - bootStarted;
  const kept = await run(copy, "cat /berth/work/artifact.txt; ls /berth/work/node_modules | head -1");
  report("sandbox from snapshot has the setup output", kept.includes("built") && kept.includes("left-pad"), `boot ${boot} ms`);
  const moved = await run(copy, "mv /berth/work /berth/session-x && cd /berth/session-x && node -e \"console.log(require('left-pad')('a',3))\"");
  report("workspace can be renamed per session", moved.trim() === "  a", moved.slice(0, 80));
} finally {
  for (const id of made) await Sandbox.kill(id).catch(() => undefined);
  if (snapshotId) await Sandbox.deleteSnapshot(snapshotId).catch((error) => console.log(`snapshot left behind: ${error}`));
  if (secretId) await (Secret as any).destroy(secretId).catch((error: unknown) => console.log(`secret left behind: ${error}`));
}
