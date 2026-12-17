import { credentialsDelete, credentialsList, credentialsSet, VariableName } from "@berth/contract";
import { Plus } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button } from "../components/ui/button.tsx";
import { Card, CardHeader, PageHeader } from "../components/ui/card.tsx";
import { ConfirmDialog } from "../components/ui/confirm.tsx";
import { Dialog } from "../components/ui/dialog.tsx";
import { Field } from "../components/ui/field.tsx";
import { Input } from "../components/ui/input.tsx";
import { Empty, ErrorState, Loading } from "../components/ui/states.tsx";
import { Status } from "../components/ui/status.tsx";
import { useOp, useOpMutation } from "../lib/api.ts";
import { ago, exactTime } from "../lib/time.ts";
import { problem } from "../lib/validate.ts";

const presets: ReadonlyArray<{ name: string; title: string; detail: string }> = [
  { name: "CLAUDE_CODE_OAUTH_TOKEN", title: "Claude subscription", detail: "Run claude setup-token and paste what it prints. Claude Code then uses your Pro or Max plan." },
  { name: "ANTHROPIC_API_KEY", title: "Anthropic API key", detail: "Claude Code bills the Anthropic API instead of a subscription." },
  { name: "OPENAI_API_KEY", title: "OpenAI API key", detail: "For Codex." },
  { name: "GITHUB_TOKEN", title: "GitHub token", detail: "Clones private repositories, pushes branches and lists repositories to pick from." },
];

type Editing = { mode: "add" | "rotate"; name: string; fixedName: boolean } | null;

export function CredentialsPage() {
  const credentials = useOp(credentialsList, {});
  const [editing, setEditing] = useState<Editing>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const remove = useOpMutation(credentialsDelete, { invalidates: [credentialsList] });

  const stored = new Map((credentials.data ?? []).map((credential) => [credential.name, credential]));
  const custom = (credentials.data ?? []).filter((credential) => !presets.some((preset) => preset.name === credential.name));

  const row = (name: string, title: string, detail?: string) => {
    const credential = stored.get(name);
    return (
      <li key={name} className="flex items-center gap-4 border-b px-4 py-3 last:border-0">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-[13px] font-medium">{title}</span>
            {title !== name ? <code className="font-mono text-[12px] text-muted-foreground">{name}</code> : null}
          </div>
          {detail ? <p className="mt-0.5 text-xs text-muted-foreground">{detail}</p> : null}
        </div>
        <div className="w-36 shrink-0 text-right">
          {credential ? (
            <Status tone="success" className="justify-end">
              <span title={exactTime(credential.updatedAt)}>Set {ago(credential.updatedAt)}</span>
            </Status>
          ) : (
            <Status tone="neutral">Not set</Status>
          )}
        </div>
        <div className="flex w-[148px] shrink-0 justify-end gap-1">
          {credential ? (
            <>
              <Button size="sm" onClick={() => setEditing({ mode: "rotate", name, fixedName: true })}>
                Rotate
              </Button>
              <Button size="sm" variant="danger-ghost" onClick={() => setRemoving(name)}>
                Remove
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={() => setEditing({ mode: "add", name, fixedName: true })}>
              Add
            </Button>
          )}
        </div>
      </li>
    );
  };

  return (
    <>
      <PageHeader
        title="Credentials"
        description="Logins for agents and git. Every thread gets them as environment variables. Values are write-only: berth never shows them again."
        action={
          <Button variant="primary" onClick={() => setEditing({ mode: "add", name: "", fixedName: false })}>
            <Plus />
            Add credential
          </Button>
        }
      />
      {credentials.isPending ? (
        <Card>
          <Loading />
        </Card>
      ) : credentials.isError ? (
        <ErrorState error={credentials.error} onRetry={() => credentials.refetch()} />
      ) : (
        <div className="grid gap-6">
          <Card>
            <CardHeader title="Agents and git" />
            <ul>{presets.map((preset) => row(preset.name, preset.title, preset.detail))}</ul>
          </Card>
          <Card>
            <CardHeader title="Other" description="Anything else your threads need, by variable name." />
            {custom.length === 0 ? (
              <Empty title="No other credentials" />
            ) : (
              <ul>{custom.map((credential) => row(credential.name, credential.name))}</ul>
            )}
          </Card>
        </div>
      )}
      {editing ? <CredentialDialog key={`${editing.mode}:${editing.name}`} editing={editing} onClose={() => setEditing(null)} /> : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing ?? ""}?`}
        description="New threads won't get it. Threads already running keep the value they started with."
        confirmLabel="Remove"
        onConfirm={() => remove.mutateAsync({ name: removing! })}
      />
    </>
  );
}

function CredentialDialog({ editing, onClose }: { readonly editing: NonNullable<Editing>; readonly onClose: () => void }) {
  const [open, setOpen] = useState(true);
  const close = () => {
    setOpen(false);
    setTimeout(onClose, 200);
  };
  const [name, setName] = useState(editing.name);
  const [value, setValue] = useState("");
  const [attempted, setAttempted] = useState(false);
  const save = useOpMutation(credentialsSet, { invalidates: [credentialsList], onSuccess: close });
  const nameProblem = problem(VariableName, name.trim());
  const valueProblem = value.length === 0 ? "is required" : value.length > 32_768 ? "is at most 32 KB" : null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    if (nameProblem || valueProblem) return;
    save.mutate({ name: name.trim(), value });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={editing.mode === "rotate" ? `Rotate ${editing.name}` : editing.fixedName ? `Add ${editing.name}` : "Add a credential"}
      description={
        editing.mode === "rotate"
          ? "The new value replaces the old one for new threads. Running threads keep the value they started with."
          : "Stored encrypted. You won't be able to see the value again."
      }
    >
      <form onSubmit={submit} noValidate className="grid gap-3">
        {editing.fixedName ? null : (
          <Field label="Name" htmlFor="credential-name" error={attempted ? nameProblem : null}>
            <Input
              id="credential-name"
              value={name}
              autoFocus
              spellCheck={false}
              autoComplete="off"
              placeholder="NPM_TOKEN"
              className="font-mono"
              aria-invalid={(attempted && Boolean(nameProblem)) || undefined}
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
        )}
        <Field label="Value" htmlFor="credential-value" error={attempted ? valueProblem : null}>
          <Input
            id="credential-value"
            type="password"
            value={value}
            autoFocus={editing.fixedName}
            spellCheck={false}
            autoComplete="off"
            className="font-mono text-[12.5px]"
            aria-invalid={(attempted && Boolean(valueProblem)) || undefined}
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
        {save.error ? <ErrorState error={save.error} /> : null}
        <div className="flex justify-end gap-2 pt-2 pb-3">
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary" pending={save.isPending}>
            {editing.mode === "rotate" ? "Replace value" : "Save"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
