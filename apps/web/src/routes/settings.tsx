import {
  accountGet,
  accountSandboxProviders,
  accountUseSandboxProvider,
  apiKeysCreate,
  apiKeysDelete,
  apiKeysList,
  connectionsList,
  connectionsRevoke,
  Name,
} from "@t3cloud/contract";
import { Plus, TriangleAlert } from "lucide-react";
import { useState, type FormEvent } from "react";
import { ConnectButton } from "../components/connect.tsx";
import { PhoneNotifications } from "../components/phone-notifications.tsx";
import { accountQueries, SandboxProviderForm } from "../components/sandbox-provider.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card, CardHeader, PageHeader } from "../components/ui/card.tsx";
import { ConfirmDialog } from "../components/ui/confirm.tsx";
import { CopyField } from "../components/ui/copy.tsx";
import { Dialog } from "../components/ui/dialog.tsx";
import { Field } from "../components/ui/field.tsx";
import { Input } from "../components/ui/input.tsx";
import { Empty, ErrorState, Loading } from "../components/ui/states.tsx";
import { Badge, Status } from "../components/ui/status.tsx";
import { useOp, useOpMutation } from "../lib/api.ts";
import { providerLabel, type Provider } from "../lib/sandbox-provider.ts";
import { ago, exactTime } from "../lib/time.ts";
import { problem } from "../lib/validate.ts";

export function SettingsPage() {
  return (
    <>
      <PageHeader title="Settings" />
      <div className="grid gap-6">
        <SandboxAccount />
        <Agents />
        <ApiKeys />
        <Connections />
        <PhoneNotifications />
      </div>
    </>
  );
}

function SandboxAccount() {
  const account = useOp(accountGet, {}, { staleTime: 60_000 });
  const providers = useOp(accountSandboxProviders, {}, { staleTime: 60_000 });
  const [switching, setSwitching] = useState<Provider | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const change = useOpMutation(accountUseSandboxProvider, { invalidates: accountQueries, onSuccess: () => setSaved(switching?.name ?? null) });
  const sandbox = account.data?.sandboxAccount;
  const failed = [account, providers].find((query) => query.isError);
  const ready = providers.data?.filter((provider) => provider.configured) ?? [];
  return (
    <Card>
      <CardHeader
        title="Sandbox providers"
        description="Where your builds and threads run. Each environment can choose one, or follow the default."
        action={
          sandbox ? (
            sandbox.configured ? (
              <Status tone="success">{sandbox.fromDeployment ? "Provided by this t3cloud" : "Key set"}</Status>
            ) : (
              <Status tone="warning">Not set</Status>
            )
          ) : null
        }
      />
      {failed ? (
        <ErrorState className="m-3" error={failed.error} onRetry={() => failed.refetch()} />
      ) : !sandbox || !providers.data ? (
        <Loading />
      ) : (
        <>
          {ready.length > 0 ? (
            <ul className="divide-y border-b">
              {ready.map((provider) => (
                <li key={provider.id} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
                  <span className="mr-auto font-medium">{providerLabel(provider)}</span>
                  {provider.active ? (
                    <Status tone="success">Default</Status>
                  ) : (
                    <Button size="sm" onClick={() => { setSaved(null); setSwitching(provider); }}>Make default</Button>
                  )}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="grid max-w-md gap-3 px-4 py-4">
            {sandbox.fromDeployment ? (
              <p className="text-[13px] text-muted-foreground">
                This t3cloud runs sandboxes on an account its operator set up, so you don't need a key. A key of your own for the
                same provider replaces it, and a key for another provider lets your environments choose that one.
              </p>
            ) : null}
            <SandboxProviderForm providers={providers.data} onSaved={(provider) => setSaved(provider.name)} />
            {saved ? <Status tone="success">{saved} saved</Status> : null}
          </div>
        </>
      )}
      <ConfirmDialog
        open={switching !== null}
        onOpenChange={(open) => { if (!open) setSwitching(null); }}
        title={`Make ${switching?.name} the default?`}
        description="Environments that follow the default are built again there. Threads you already have stay where they are."
        confirmLabel="Make default"
        confirmVariant="primary"
        onConfirm={async () => switching && change.mutateAsync({ provider: switching.id })}
      />
    </Card>
  );
}

function Agents() {
  const url = `${window.location.origin}/t3cloud/mcp`;
  return (
    <Card>
      <CardHeader title="Agents on your machines" description="Let Codex, Claude Code or any MCP client manage your environments and threads." />
      <div className="grid grid-cols-1 gap-4 px-4 py-4">
        <Field label="Claude Code">
          <CopyField value={`claude mcp add --transport http t3cloud ${url}`} label="Claude Code command" />
        </Field>
        <Field label="Codex">
          <CopyField value={`codex mcp add t3cloud --url ${url}`} label="Codex command" />
        </Field>
        <Field label="Any other client" hint="It signs in through your browser, or with an API key as a bearer token. Agents in t3cloud threads already have these tools.">
          <CopyField value={url} label="MCP address" />
        </Field>
      </div>
    </Card>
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
        description="Keys act as you in this organization, for the CLI (T3CLOUD_API_KEY), the API and agents."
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
            <p>This is the only time t3cloud shows this key. Store it somewhere safe before you close this.</p>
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
      <CardHeader title="T3 Code connections" description="The T3 Code apps you paired with t3cloud, and the machines you linked to it." action={<ConnectButton />} />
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
                      connection.kind === "machine" ? "linked machine" : connection.clientDeviceType,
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
        description="It loses access to t3cloud at once. Connect it again to get it back."
        confirmLabel="Revoke"
        onConfirm={() => revoke.mutateAsync({ id: revoking! })}
      />
    </Card>
  );
}
