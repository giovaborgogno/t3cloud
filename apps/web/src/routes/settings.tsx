import {
  accountGet,
  accountSetSandboxKey,
  accountSetSandboxPlan,
  RAISED_CPU_CHOICES,
  RAISED_MEMORY_CHOICES,
  apiKeysCreate,
  apiKeysDelete,
  apiKeysList,
  connectionsList,
  connectionsRevoke,
  Name,
} from "@berth/contract";
import { Plus, TriangleAlert } from "lucide-react";
import { useState, type FormEvent } from "react";
import { ConnectButton } from "../components/connect.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card, CardHeader, PageHeader } from "../components/ui/card.tsx";
import { ConfirmDialog } from "../components/ui/confirm.tsx";
import { CopyField } from "../components/ui/copy.tsx";
import { Dialog } from "../components/ui/dialog.tsx";
import { Field } from "../components/ui/field.tsx";
import { Input } from "../components/ui/input.tsx";
import { Segmented } from "../components/ui/segmented.tsx";
import { Empty, ErrorState, Loading } from "../components/ui/states.tsx";
import { Badge, Status } from "../components/ui/status.tsx";
import { useOp, useOpMutation } from "../lib/api.ts";
import { ago, exactTime } from "../lib/time.ts";
import { problem } from "../lib/validate.ts";

export function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" />
      <div className="grid gap-6">
        <SandboxAccount />
        <ApiKeys />
        <Connections />
      </div>
    </>
  );
}

function SandboxAccount() {
  const account = useOp(accountGet, {}, { staleTime: 60_000 });
  const [apiKey, setApiKey] = useState("");
  const [saved, setSaved] = useState(false);
  const save = useOpMutation(accountSetSandboxKey, {
    invalidates: [accountGet],
    onSuccess: () => {
      setApiKey("");
      setSaved(true);
    },
  });
  const keyProblem = apiKey.length < 8 ? "is at least 8 characters" : apiKey.length > 512 ? "is at most 512 characters" : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (keyProblem) return;
    setSaved(false);
    save.mutate({ apiKey });
  };
  const sandbox = account.data?.sandboxAccount;
  return (
    <Card>
      <CardHeader
        title="Sandbox account"
        description="The E2B account your builds and threads run on. The key is checked with E2B, stored encrypted and never shown again."
        action={
          sandbox ? (
            sandbox.configured ? (
              <Status tone="success">{sandbox.fromDeployment ? "Provided by this berth" : "Key set"}</Status>
            ) : (
              <Status tone="warning">Not set</Status>
            )
          ) : null
        }
      />
      {account.isPending ? (
        <Loading />
      ) : account.isError ? (
        <ErrorState className="m-3" error={account.error} onRetry={() => account.refetch()} />
      ) : (
        <form onSubmit={submit} noValidate className="grid gap-3 px-4 py-4">
          {sandbox?.fromDeployment ? (
            <p className="text-[13px] text-muted-foreground">
              This berth runs sandboxes on an account its operator set up, so you don't need a key. Setting your own makes your
              sandboxes run on it instead.
            </p>
          ) : null}
          <Field
            label={sandbox?.configured && !sandbox.fromDeployment ? "Replace E2B API key" : "E2B API key"}
            htmlFor="e2b-key"
            hint={
              <>
                Find it at{" "}
                <a href="https://e2b.dev/dashboard?tab=keys" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
                  e2b.dev/dashboard
                </a>
                .
              </>
            }
          >
            <div className="flex max-w-md gap-2">
              <Input
                id="e2b-key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={apiKey}
                placeholder={sandbox?.configured && !sandbox.fromDeployment ? "••••••••••••  set" : "e2b_…"}
                className="font-mono"
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setSaved(false);
                }}
              />
              <Button type="submit" variant="primary" pending={save.isPending} disabled={Boolean(keyProblem)}>
                {sandbox?.configured && !sandbox.fromDeployment ? "Replace" : "Save"}
              </Button>
            </div>
          </Field>
          {save.error ? <ErrorState error={save.error} /> : null}
          {saved ? <Status tone="success">Saved. New builds and threads use this account.</Status> : null}
        </form>
      )}
      {sandbox ? <SandboxPlan limits={sandbox.limits} /> : null}
    </Card>
  );
}

const planOptions = [
  { value: "hobby", label: "Hobby" },
  { value: "pro", label: "Pro" },
  { value: "raised", label: "Pro, raised limits" },
] as const;

function SandboxPlan({ limits }: { readonly limits: { plan: "hobby" | "pro" | "raised"; cpus: number; memoryGb: number; diskGb: number } }) {
  const save = useOpMutation(accountSetSandboxPlan, { invalidates: [accountGet] });
  const raised = {
    cpus: (RAISED_CPU_CHOICES as readonly number[]).includes(limits.cpus) ? (limits.cpus as (typeof RAISED_CPU_CHOICES)[number]) : 8,
    memoryGb: (RAISED_MEMORY_CHOICES as readonly number[]).includes(limits.memoryGb)
      ? (limits.memoryGb as (typeof RAISED_MEMORY_CHOICES)[number])
      : 8,
  };
  return (
    <div className="grid gap-3 border-t px-4 py-4">
      <Field
        label="E2B plan"
        hint={
          <>
            Decides the sandbox sizes environments can pick: up to {limits.cpus} vCPUs, {limits.memoryGb} GB of memory and {limits.diskGb} GB
            of disk now. More than 8 vCPUs or 8 GB needs E2B Pro and a request to support@e2b.dev; see{" "}
            <a href="https://e2b.dev/pricing" target="_blank" rel="noreferrer" className="underline underline-offset-2 hover:text-foreground">
              e2b.dev/pricing
            </a>
            .
          </>
        }
      >
        <Segmented
          label="E2B plan"
          options={planOptions}
          value={limits.plan}
          onChange={(plan) => save.mutate(plan === "raised" ? { plan, ...raised } : { plan })}
        />
      </Field>
      {limits.plan === "raised" ? (
        <div className="flex flex-wrap gap-6">
          <Field label="vCPUs E2B granted">
            <Segmented
              label="vCPUs E2B granted"
              options={RAISED_CPU_CHOICES.map((value) => ({ value, label: String(value) }))}
              value={raised.cpus}
              onChange={(cpus) => save.mutate({ plan: "raised", cpus, memoryGb: raised.memoryGb })}
            />
          </Field>
          <Field label="Memory E2B granted">
            <Segmented
              label="Memory E2B granted"
              options={RAISED_MEMORY_CHOICES.map((value) => ({ value, label: `${value} GB` }))}
              value={raised.memoryGb}
              onChange={(memoryGb) => save.mutate({ plan: "raised", cpus: raised.cpus, memoryGb })}
            />
          </Field>
        </div>
      ) : null}
      {save.error ? <ErrorState error={save.error} /> : null}
    </div>
  );
}

function ApiKeys() {
  const keys = useOp(apiKeysList, {});
  const [creating, setCreating] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const remove = useOpMutation(apiKeysDelete, { invalidates: [apiKeysList] });
  return (
    <Card>
      <CardHeader
        title="API keys"
        description="Keys act as you in this organization, for the CLI (BERTH_API_KEY), the API and berth mcp."
        action={
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus />
            Create key
          </Button>
        }
      />
      {keys.isPending ? (
        <Loading />
      ) : keys.isError ? (
        <ErrorState className="m-3" error={keys.error} onRetry={() => keys.refetch()} />
      ) : keys.data.length === 0 ? (
        <Empty title="No API keys" />
      ) : (
        <ul>
          {keys.data.map((key) => (
            <li key={key.id} className="flex items-center gap-3 border-b px-4 py-2.5 last:border-0">
              <span className="min-w-0 flex-1 truncate text-[13px] font-medium">{key.name ?? "Unnamed key"}</span>
              {key.start ? <Badge>{key.start}…</Badge> : null}
              <span className="w-28 text-right text-xs text-muted-foreground" title={exactTime(key.createdAt)}>
                created {ago(key.createdAt)}
              </span>
              <Button size="sm" variant="danger-ghost" onClick={() => setRemoving({ id: key.id, name: key.name ?? "this key" })}>
                Delete
              </Button>
            </li>
          ))}
        </ul>
      )}
      {creating ? <CreateKeyDialog onClose={() => setCreating(false)} /> : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Delete ${removing?.name ?? "key"}?`}
        description="Anything using it stops working at once."
        confirmLabel="Delete key"
        onConfirm={() => remove.mutateAsync({ id: removing!.id })}
      />
    </Card>
  );
}

function CreateKeyDialog({ onClose }: { readonly onClose: () => void }) {
  const [open, setOpen] = useState(true);
  const [name, setName] = useState("");
  const [attempted, setAttempted] = useState(false);
  const create = useOpMutation(apiKeysCreate, { invalidates: [apiKeysList] });
  const nameProblem = problem(Name, name.trim());
  const close = () => {
    setOpen(false);
    setTimeout(onClose, 200);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    if (nameProblem) return;
    create.mutate({ name: name.trim() });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={create.data ? "Copy your new key" : "Create an API key"}
      description={create.data ? undefined : "Name it after where you'll use it."}
      footer={create.data ? <Button variant="primary" onClick={close}>Done</Button> : undefined}
    >
      {create.data ? (
        <div className="grid grid-cols-1 gap-3">
          <CopyField value={create.data.key} label="API key" />
          <div className="flex gap-2.5 rounded-lg bg-warning-soft px-3 py-2.5 text-[12.5px]">
            <TriangleAlert className="mt-px size-4 shrink-0 text-warning" />
            <p>This is the only time berth shows this key. Store it somewhere safe before you close this.</p>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="grid gap-3">
          <Field label="Name" htmlFor="key-name" error={attempted ? nameProblem : null}>
            <Input
              id="key-name"
              value={name}
              autoFocus
              autoComplete="off"
              placeholder="laptop CLI"
              aria-invalid={(attempted && Boolean(nameProblem)) || undefined}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          {create.error ? <ErrorState error={create.error} /> : null}
          <div className="flex justify-end gap-2 pt-2 pb-3">
            <Button onClick={close}>Cancel</Button>
            <Button type="submit" variant="primary" pending={create.isPending}>
              Create key
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function Connections() {
  const connections = useOp(connectionsList, {});
  const [revoking, setRevoking] = useState<string | null>(null);
  const revoke = useOpMutation(connectionsRevoke, { invalidates: [connectionsList] });
  return (
    <Card>
      <CardHeader title="T3 Code connections" description="The T3 Code apps you paired with berth." action={<ConnectButton />} />
      {connections.isPending ? (
        <Loading />
      ) : connections.isError ? (
        <ErrorState className="m-3" error={connections.error} onRetry={() => connections.refetch()} />
      ) : connections.data.length === 0 ? (
        <Empty title="No connected apps">Connect T3 Code once per device to see your environments in it.</Empty>
      ) : (
        <ul>
          {connections.data.map((connection) => {
            const pending = connection.lastSeenAt === null && connection.clientLabel === null;
            return (
              <li key={connection.id} className="flex items-center gap-3 border-b px-4 py-2.5 last:border-0">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium">{connection.clientLabel ?? (pending ? "Pairing link, not used yet" : "T3 Code")}</div>
                  <div className="text-xs text-muted-foreground">
                    {[
                      connection.clientDeviceType,
                      `created ${ago(connection.createdAt)}`,
                      connection.lastSeenAt ? `last seen ${ago(connection.lastSeenAt)}` : null,
                      `expires ${ago(connection.expiresAt)}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </div>
                </div>
                <Button size="sm" variant="danger-ghost" onClick={() => setRevoking(connection.id)}>
                  Revoke
                </Button>
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title="Revoke this connection?"
        description="The app loses access to berth at once. Pair it again to get it back."
        confirmLabel="Revoke"
        onConfirm={() => revoke.mutateAsync({ id: revoking! })}
      />
    </Card>
  );
}
