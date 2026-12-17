import { Collapsible } from "@base-ui/react/collapsible";
import {
  accountGet,
  cpuChoices,
  diskChoices,
  environmentsCreate,
  environmentsUpdate,
  limitsFor,
  memoryChoices,
  ProviderKinds,
  repositoriesAvailable,
  sizeProblem,
} from "@berth/contract";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Lock, Plus, X } from "lucide-react";
import { useId, useMemo, useState, type ClipboardEvent, type FormEvent, type ReactNode } from "react";
import { useOp } from "../lib/api.ts";
import { cn } from "../lib/cn.ts";
import {
  check,
  createInput,
  newKey,
  parseDotEnv,
  providerLabels,
  summaries,
  updateInput,
  type Draft,
  type DraftProblems,
  type RepositoryDraft,
  type VariableDraft,
} from "../lib/draft.ts";
import { problem } from "../lib/validate.ts";
import { Button } from "./ui/button.tsx";
import { Checkbox } from "./ui/checkbox.tsx";
import { Field, FieldError } from "./ui/field.tsx";
import { Input, Textarea } from "./ui/input.tsx";
import { Segmented } from "./ui/segmented.tsx";
import { ErrorState } from "./ui/states.tsx";
import { Switch } from "./ui/switch.tsx";

type Section = "network" | "setupScript" | "variables" | "providers" | "resources";

export function EnvironmentForm({
  initial,
  environmentId,
  submitLabel,
  pending,
  error,
  onSubmit,
  onCancel,
}: {
  readonly initial: Draft;
  readonly environmentId?: string;
  readonly submitLabel: string;
  readonly pending: boolean;
  readonly error: unknown;
  readonly onSubmit: (draft: Draft) => void;
  readonly onCancel?: () => void;
}) {
  const [draft, setDraft] = useState(initial);
  const [attempted, setAttempted] = useState(false);
  const [open, setOpen] = useState<Section | null>(null);
  const problems = useMemo(() => check(draft), [draft]);
  const summary = summaries(draft);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(initial), [draft, initial]);
  const shown: DraftProblems | null = attempted ? problems : null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    if (problems.count > 0) {
      if (problems.hosts) setOpen("network");
      else if (problems.setupScript) setOpen("setupScript");
      else if (Object.keys(problems.variables).length) setOpen("variables");
      else if (problems.providers) setOpen("providers");
      return;
    }
    const contractProblem = environmentId
      ? problem(environmentsUpdate.input, updateInput(environmentId, draft))
      : problem(environmentsCreate.input, createInput(draft));
    if (contractProblem) return;
    onSubmit(draft);
  };

  const contractProblem = attempted
    ? environmentId
      ? problem(environmentsUpdate.input, updateInput(environmentId, draft))
      : problem(environmentsCreate.input, createInput(draft))
    : null;

  const toggle = (section: Section) => (next: boolean) => setOpen(next ? section : open === section ? null : open);

  return (
    <form onSubmit={submit} noValidate className="grid">
      <div className="grid gap-5 px-4 py-4">
        <Field label="Name" htmlFor="environment-name" error={shown?.name ?? (draft.name && problems.name) ?? null}>
          <Input
            id="environment-name"
            value={draft.name}
            maxLength={64}
            placeholder="acme-api"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={Boolean(shown?.name) || undefined}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            className="max-w-sm"
          />
        </Field>
        <Repositories
          repositories={draft.repositories}
          problems={shown?.repositories ?? {}}
          onChange={(repositories) => setDraft({ ...draft, repositories })}
        />
      </div>
      <div className="border-t">
        <Row title="Network" summary={summary.network} open={open === "network"} onOpenChange={toggle("network")} invalid={Boolean(shown?.hosts)}>
          <NetworkPanel draft={draft} error={shown?.hosts ?? null} onChange={(network) => setDraft({ ...draft, network })} />
        </Row>
        <Row
          title="Setup script"
          summary={summary.setupScript}
          open={open === "setupScript"}
          onOpenChange={toggle("setupScript")}
          invalid={Boolean(shown?.setupScript)}
        >
          <SetupScriptPanel value={draft.setupScript} error={shown?.setupScript ?? null} onChange={(setupScript) => setDraft({ ...draft, setupScript })} />
        </Row>
        <Row
          title="Variables"
          summary={summary.variables}
          open={open === "variables"}
          onOpenChange={toggle("variables")}
          invalid={Boolean(shown && Object.keys(shown.variables).length)}
        >
          <VariablesPanel
            variables={draft.variables}
            problems={shown?.variables ?? {}}
            onChange={(variables) => setDraft({ ...draft, variables })}
          />
        </Row>
        <Row
          title="Agent providers"
          summary={summary.providers}
          open={open === "providers"}
          onOpenChange={toggle("providers")}
          invalid={Boolean(shown?.providers)}
        >
          <ProvidersPanel draft={draft} error={shown?.providers ?? null} onChange={(providers) => setDraft({ ...draft, providers })} />
        </Row>
        <Row
          title="Sandbox size"
          summary={summary.resources}
          open={open === "resources"}
          onOpenChange={toggle("resources")}
          invalid={false}
        >
          <ResourcesPanel draft={draft} onChange={(resources) => setDraft({ ...draft, resources })} />
        </Row>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-3 border-t px-4 py-3">
        <div className="mr-auto min-w-0 text-[12.5px]">
          {error ? (
            <ErrorState error={error} className="py-2" />
          ) : attempted && problems.count > 0 ? (
            <FieldError>Fix the {problems.count === 1 ? "field" : `${problems.count} fields`} marked above.</FieldError>
          ) : contractProblem ? (
            <FieldError>{contractProblem}</FieldError>
          ) : (
            <span className="text-muted-foreground">Saving starts a build. Threads that exist keep their sandbox.</span>
          )}
        </div>
        {onCancel ? (
          <Button onClick={onCancel} disabled={pending}>
            Cancel
          </Button>
        ) : dirty ? (
          <Button
            onClick={() => {
              setDraft(initial);
              setAttempted(false);
            }}
            disabled={pending}
          >
            Discard
          </Button>
        ) : null}
        <Button type="submit" variant="primary" pending={pending} disabled={!dirty && Boolean(environmentId)}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

function Row({
  title,
  summary,
  open,
  onOpenChange,
  invalid,
  children,
}: {
  readonly title: string;
  readonly summary: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly invalid: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Collapsible.Root open={open} onOpenChange={(next) => onOpenChange(next)} className="border-b last:border-b-0">
      <Collapsible.Trigger className="group flex h-11 w-full items-center gap-3 px-4 text-left outline-none transition-colors duration-100 hover:bg-muted/60 focus-visible:bg-muted/60">
        <span className="w-32 shrink-0 text-[13px] font-medium">{title}</span>
        <span className={cn("min-w-0 flex-1 truncate text-[13px]", invalid ? "text-danger" : "text-muted-foreground")}>{summary}</span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-out group-data-[panel-open]:rotate-90" />
      </Collapsible.Trigger>
      <Collapsible.Panel className="h-[var(--collapsible-panel-height)] overflow-hidden transition-[height] duration-200 ease-[cubic-bezier(0.2,0,0,1)] data-[ending-style]:h-0 data-[starting-style]:h-0">
        <div className="px-4 pt-1 pb-4">{children}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

function Repositories({
  repositories,
  problems,
  onChange,
}: {
  readonly repositories: readonly RepositoryDraft[];
  readonly problems: DraftProblems["repositories"];
  readonly onChange: (repositories: readonly RepositoryDraft[]) => void;
}) {
  const listId = useId();
  const [added, setAdded] = useState<string | null>(null);
  const available = useOp(repositoriesAvailable, {}, { staleTime: 60_000, retry: false });
  const update = (key: string, patch: Partial<RepositoryDraft>) =>
    onChange(repositories.map((repository) => (repository.key === key ? { ...repository, ...patch } : repository)));
  return (
    <div className="grid gap-2">
      <div className="flex items-baseline justify-between">
        <span className="text-[13px] font-medium">Repositories</span>
        <span className="text-xs text-muted-foreground">Cloned on their default branch, each into its own folder.</span>
      </div>
      {available.data?.length ? (
        <datalist id={listId}>
          {available.data.map((repository) => (
            <option key={repository.fullName} value={repository.fullName}>
              {repository.private ? "private" : "public"}
            </option>
          ))}
        </datalist>
      ) : null}
      {repositories.length > 0 ? (
        <div className="grid gap-2">
          <div className="grid grid-cols-[minmax(0,1fr)_120px_120px_28px] gap-2 text-[11.5px] text-muted-foreground">
            <span>URL or owner/name</span>
            <span>Branch or ref</span>
            <span>Folder</span>
          </div>
          {repositories.map((repository) => {
            const issue = problems[repository.key];
            return (
              <div key={repository.key} className="grid gap-1">
                <div className="grid grid-cols-[minmax(0,1fr)_120px_120px_28px] items-center gap-2">
                  <Input
                    aria-label="Repository URL"
                    autoFocus={repository.key === added}
                    value={repository.url}
                    list={available.data?.length ? listId : undefined}
                    placeholder="octocat/Hello-World"
                    spellCheck={false}
                    autoComplete="off"
                    aria-invalid={Boolean(issue?.url) || undefined}
                    className="font-mono text-[12.5px]"
                    onChange={(event) => update(repository.key, { url: event.target.value })}
                  />
                  <Input
                    aria-label="Branch or ref"
                    value={repository.ref}
                    placeholder="default"
                    spellCheck={false}
                    aria-invalid={Boolean(issue?.ref) || undefined}
                    className="font-mono text-[12.5px]"
                    onChange={(event) => update(repository.key, { ref: event.target.value })}
                  />
                  <Input
                    aria-label="Folder"
                    value={repository.folder}
                    placeholder={repository.url.trim().replace(/\.git$/, "").split("/").pop() || "folder"}
                    spellCheck={false}
                    aria-invalid={Boolean(issue?.folder) || undefined}
                    className="font-mono text-[12.5px]"
                    onChange={(event) => update(repository.key, { folder: event.target.value })}
                  />
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="Remove repository"
                    onClick={() => onChange(repositories.filter((other) => other.key !== repository.key))}
                  >
                    <X />
                  </Button>
                </div>
                {issue ? (
                  <FieldError>
                    {[issue.url && `URL ${issue.url}`, issue.ref && `Ref ${issue.ref}`, issue.folder && `Folder ${issue.folder}`]
                      .filter(Boolean)
                      .join(". ")}
                  </FieldError>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="text-[13px] text-muted-foreground">No repositories. Threads start in an empty folder.</p>
      )}
      <div>
        <Button
          size="sm"
          onClick={() => {
            const key = newKey();
            setAdded(key);
            onChange([...repositories, { key, url: "", ref: "", folder: "" }]);
          }}
        >
          <Plus />
          Add repository
        </Button>
      </div>
    </div>
  );
}

function NetworkPanel({ draft, error, onChange }: { readonly draft: Draft; readonly error: string | null; readonly onChange: (network: Draft["network"]) => void }) {
  const options = [
    { mode: "full" as const, title: "Full internet", detail: "Sandboxes can reach any host." },
    { mode: "limited" as const, title: "Limited", detail: "Only the hosts below, plus what berth itself needs." },
  ];
  return (
    <div className="grid gap-4">
      <div role="radiogroup" aria-label="Network access" className="grid gap-2 sm:grid-cols-2">
        {options.map((option) => (
          <button
            key={option.mode}
            type="button"
            role="radio"
            aria-checked={draft.network.mode === option.mode}
            onClick={() => onChange({ ...draft.network, mode: option.mode })}
            className={cn(
              "grid gap-0.5 rounded-lg px-3 py-2.5 text-left shadow-[inset_0_0_0_1px_var(--border)] outline-none transition-[box-shadow,background-color] duration-150 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/60",
              draft.network.mode === option.mode && "bg-muted/40 shadow-[inset_0_0_0_1.5px_var(--foreground)]",
            )}
          >
            <span className="text-[13px] font-medium">{option.title}</span>
            <span className="text-xs text-muted-foreground">{option.detail}</span>
          </button>
        ))}
      </div>
      {draft.network.mode === "limited" ? (
        <>
          <Field label="Allowed hosts" htmlFor="network-hosts" error={error} hint="One per line. *.example.com allows its subdomains.">
            <Textarea
              id="network-hosts"
              value={draft.network.hosts}
              spellCheck={false}
              placeholder={"api.example.com\n*.internal.example.com"}
              aria-invalid={Boolean(error) || undefined}
              className="min-h-24 font-mono text-[12.5px]"
              onChange={(event) => onChange({ ...draft.network, hosts: event.target.value })}
            />
          </Field>
          <label className="flex items-start gap-3">
            <Switch
              aria-label="Allow package managers"
              checked={draft.network.packageManagers}
              onCheckedChange={(packageManagers) => onChange({ ...draft.network, packageManagers })}
              className="mt-0.5"
            />
            <span className="grid gap-0.5">
              <span className="text-[13px] font-medium">Allow package managers</span>
              <span className="text-xs text-muted-foreground">npm, PyPI, crates.io and the other common registries.</span>
            </span>
          </label>
        </>
      ) : null}
    </div>
  );
}

function SetupScriptPanel({ value, error, onChange }: { readonly value: string; readonly error: string | null; readonly onChange: (value: string) => void }) {
  return (
    <Field
      label="Bash script"
      htmlFor="setup-script"
      error={error}
      hint="Runs once per build in the folder that holds the repositories, with the variables and secrets set. Every new thread starts from its result."
    >
      <Textarea
        id="setup-script"
        value={value}
        spellCheck={false}
        placeholder={"bun install\nbun run build"}
        aria-invalid={Boolean(error) || undefined}
        className="min-h-36 font-mono text-[12.5px]"
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}

function VariablesPanel({
  variables,
  problems,
  onChange,
}: {
  readonly variables: readonly VariableDraft[];
  readonly problems: DraftProblems["variables"];
  readonly onChange: (variables: readonly VariableDraft[]) => void;
}) {
  const [pasteAs, setPasteAs] = useState<"variables" | "secrets">("variables");
  const [added, setAdded] = useState<string | null>(null);
  const update = (key: string, patch: Partial<VariableDraft>) =>
    onChange(variables.map((variable) => (variable.key === key ? { ...variable, ...patch } : variable)));

  const paste = (key: string) => (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData("text");
    if (!text.includes("=")) return;
    const rows = parseDotEnv(text);
    if (rows.length === 0) return;
    event.preventDefault();
    const secret = pasteAs === "secrets";
    const pasted = rows.map((row) => ({ key: newKey(), name: row.name, value: row.value, secret, stored: false }));
    const index = variables.findIndex((variable) => variable.key === key);
    const current = variables[index];
    const replaceCurrent = current && !current.name && !current.value;
    const next = [...variables];
    next.splice(index, replaceCurrent ? 1 : 0, ...pasted);
    onChange(next);
  };

  const add = () => {
    const key = newKey();
    setAdded(key);
    onChange([...variables, { key, name: "", value: "", secret: pasteAs === "secrets", stored: false }]);
  };

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">Paste a .env file into a name field to add one row per line.</p>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          Paste as
          <div role="radiogroup" aria-label="Paste rows as" className="flex rounded-md bg-muted p-0.5">
            {(["variables", "secrets"] as const).map((kind) => (
              <button
                key={kind}
                type="button"
                role="radio"
                aria-checked={pasteAs === kind}
                onClick={() => setPasteAs(kind)}
                className={cn(
                  "h-6 rounded-[5px] px-2 text-xs capitalize outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring/60",
                  pasteAs === kind ? "bg-surface text-foreground shadow-card" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {kind}
              </button>
            ))}
          </div>
        </div>
      </div>
      {variables.length > 0 ? (
        <div className="grid gap-2">
          <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_64px_28px] gap-2 text-[11.5px] text-muted-foreground">
            <span>Name</span>
            <span>Value</span>
            <span>Secret</span>
          </div>
          {variables.map((variable) => {
            const issue = problems[variable.key];
            const hidden = variable.secret && variable.stored;
            return (
              <div key={variable.key} className="grid gap-1">
                <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_64px_28px] items-center gap-2">
                  <Input
                    aria-label="Variable name"
                    autoFocus={variable.key === added}
                    value={variable.name}
                    placeholder="DATABASE_URL"
                    spellCheck={false}
                    autoComplete="off"
                    aria-invalid={Boolean(issue?.name) || undefined}
                    className="font-mono text-[12.5px]"
                    onPaste={paste(variable.key)}
                    onChange={(event) => update(variable.key, { name: event.target.value })}
                  />
                  <div className="relative">
                    {hidden ? <Lock className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" /> : null}
                    <Input
                      aria-label={`Value of ${variable.name || "variable"}`}
                      type={variable.secret ? "password" : "text"}
                      value={variable.value}
                      placeholder={hidden ? "Set · type to replace" : variable.secret ? "Secret value" : "value"}
                      spellCheck={false}
                      autoComplete="off"
                      aria-invalid={Boolean(issue?.value) || undefined}
                      className={cn("font-mono text-[12.5px]", hidden && "pl-7")}
                      onChange={(event) => update(variable.key, { value: event.target.value })}
                    />
                  </div>
                  <div className="flex justify-center">
                    <Switch
                      aria-label={`${variable.name || "Variable"} is a secret`}
                      checked={variable.secret}
                      onCheckedChange={(secret) => update(variable.key, { secret })}
                    />
                  </div>
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={`Remove ${variable.name || "variable"}`}
                    onClick={() => onChange(variables.filter((other) => other.key !== variable.key))}
                  >
                    <X />
                  </Button>
                </div>
                {issue ? (
                  <FieldError>
                    {[issue.name && `Name ${issue.name}`, issue.value && `${variable.stored && !variable.secret ? "Enter the value again to make it a variable; it" : "Value"} ${issue.value}`]
                      .filter(Boolean)
                      .join(". ")}
                  </FieldError>
                ) : !variable.secret && variable.stored ? (
                  <p className="text-xs text-muted-foreground">Its secret value can't be read back; enter the value it should have as a variable.</p>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
      <div>
        <Button size="sm" onClick={add}>
          <Plus />
          Add {pasteAs === "secrets" ? "secret" : "variable"}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        A secret is encrypted and never shown again; you can replace it. Variables stay visible here.
      </p>
    </div>
  );
}

function ProvidersPanel({
  draft,
  error,
  onChange,
}: {
  readonly draft: Draft;
  readonly error: string | null;
  readonly onChange: (providers: Draft["providers"]) => void;
}) {
  return (
    <div className="grid gap-2.5">
      {ProviderKinds.map((provider) => {
        const checked = draft.providers.includes(provider);
        return (
          <label key={provider} className="flex cursor-pointer items-start gap-3">
            <Checkbox
              checked={checked}
              onCheckedChange={(next) =>
                onChange(next ? ProviderKinds.filter((kind) => kind === provider || draft.providers.includes(kind)) : draft.providers.filter((kind) => kind !== provider))
              }
              className="mt-0.5"
            />
            <span className="grid gap-0.5">
              <span className="text-[13px] font-medium">{providerLabels[provider].name}</span>
              <span className="text-xs text-muted-foreground">{providerLabels[provider].detail}</span>
            </span>
          </label>
        );
      })}
      {error ? <FieldError>{error}</FieldError> : null}
    </div>
  );
}

function ResourcesPanel({ draft, onChange }: { readonly draft: Draft; readonly onChange: (resources: Draft["resources"]) => void }) {
  const account = useOp(accountGet, {}, { staleTime: 60_000 });
  const limits = account.data?.sandboxAccount.limits ?? limitsFor("hobby");
  const { cpus, memoryGb, diskGb } = draft.resources;
  const withCurrent = (choices: readonly number[], current: number) =>
    choices.includes(current) ? choices : [...choices, current].sort((a, b) => a - b);
  const pickCpus = (next: number) => {
    const fitting = memoryChoices(limits, next);
    const memory = fitting.includes(memoryGb)
      ? memoryGb
      : fitting.reduce((best, option) => (Math.abs(option - memoryGb) < Math.abs(best - memoryGb) ? option : best));
    onChange({ ...draft.resources, cpus: next, memoryGb: memory });
  };
  const refusal = sizeProblem(limits, draft.resources);
  const planName = { hobby: "Hobby", pro: "Pro", raised: "Pro with raised limits" }[limits.plan];
  return (
    <div className="grid gap-4">
      <Field label="vCPUs">
        <Segmented
          label="vCPUs"
          options={withCurrent(cpuChoices(limits), cpus).map((value) => ({ value, label: String(value) }))}
          value={cpus}
          onChange={pickCpus}
        />
      </Field>
      <Field label="Memory">
        <Segmented
          label="Memory"
          options={withCurrent(memoryChoices(limits, cpus), memoryGb).map((value) => ({ value, label: `${value} GB` }))}
          value={memoryGb}
          onChange={(value) => onChange({ ...draft.resources, memoryGb: value })}
        />
      </Field>
      <Field label="Free disk">
        <Segmented
          label="Free disk"
          options={withCurrent(diskChoices(limits), diskGb).map((value) => ({ value, label: `${value} GB` }))}
          value={diskGb}
          onChange={(value) => onChange({ ...draft.resources, diskGb: value })}
        />
      </Field>
      {refusal ? (
        <FieldError>{refusal}</FieldError>
      ) : (
        <p className="text-xs text-muted-foreground">
          Every thread's sandbox gets this much. The sizes follow your E2B plan, {planName}: up to {limits.cpus} vCPUs, {limits.memoryGb} GB
          and {limits.diskGb} GB of disk. Change the plan in{" "}
          <Link to="/settings" className="underline underline-offset-2 hover:text-foreground">
            Settings
          </Link>
          . A new size builds its E2B template once.
        </p>
      )}
    </div>
  );
}
