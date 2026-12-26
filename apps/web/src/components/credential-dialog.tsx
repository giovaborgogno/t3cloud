import { credentialsList, credentialsSet, repositoriesAvailable, VariableName } from "@t3cloud/contract";
import { useState, type FormEvent } from "react";
import { useOpMutation } from "../lib/api.ts";
import { problem } from "../lib/validate.ts";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";
import { Field } from "./ui/field.tsx";
import { Input } from "./ui/input.tsx";
import { ErrorState } from "./ui/states.tsx";

export type Editing = { mode: "add" | "rotate"; name: string; fixedName: boolean } | null;

export function CredentialDialog({ editing, onClose }: { readonly editing: NonNullable<Editing>; readonly onClose: () => void }) {
  const [open, setOpen] = useState(true);
  const close = () => {
    setOpen(false);
    setTimeout(onClose, 200);
  };
  const [name, setName] = useState(editing.name);
  const [value, setValue] = useState("");
  const [attempted, setAttempted] = useState(false);
  const save = useOpMutation(credentialsSet, { invalidates: name.trim() === "GITHUB_TOKEN" ? [credentialsList, repositoriesAvailable] : [credentialsList], onSuccess: close });
  const nameProblem = problem(VariableName, name.trim());
  const valueProblem = !value.trim() ? "is required" : value.length > 32_768 ? "is at most 32 KB" : null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    setAttempted(true);
    if (nameProblem || valueProblem) return;
    save.mutate({ name: name.trim(), value });
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !next && close()}
      title={editing.mode === "rotate" ? `Rotate ${editing.name}` : editing.fixedName ? `Add ${editing.name}` : "Add shared secret"}
      description={
        editing.mode === "rotate"
          ? "New builds and threads use the new value. Existing sandboxes keep their copy. If t3cloud relays requests for this key, the next request uses the new value."
          : "Builds and threads in all environments can read this secret. For supported model API keys, t3cloud sends a relay token when possible."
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
        <Field label="Value" htmlFor="credential-value" error={attempted ? valueProblem : null} hint="Encrypted and hidden after saving.">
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
        {!editing.fixedName && (
          <p className="text-xs text-muted-foreground">
            For just one environment, open its <span className="font-medium text-foreground">Configuration → Environment variables</span>.
          </p>
        )}
        {save.error ? <ErrorState error={save.error} /> : null}
        <div className="flex justify-end gap-2 pt-2 pb-3">
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary" pending={save.isPending}>
            {editing.mode === "rotate" ? "Replace value" : editing.fixedName ? "Save" : "Save shared secret"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
