import { Link, useBlocker } from "@tanstack/react-router";
import { Collapsible } from "@base-ui/react/collapsible";
import {
  accountGet,
  accountSandboxProviders,
  cpuChoices,
  credentialsList,
  githubStatus,
  diskChoices,
  environmentsCreate,
  environmentsUpdate,
  describeShape,
  describeSize,
  disksOf,
  fixedSizes,
  folderFromUrl,
  githubName,
  memoryChoices,
  networkProblem,
  ProviderKinds,
  repositoriesAvailable,
  SANDBOX_PROVIDERS,
  SANDBOX_SYSTEMS,
  sameSize,
  shapesOf,
  sizeProblem,
  systemProblem,
  withShape,
  type SandboxProviderId,
  type SizeOffer,
} from "@t3cloud/contract";
import { BookMarked, Bot, ChevronRight, Cpu, Globe, Lock, Monitor, Plus, Server, SquareTerminal, Variable, X, type LucideIcon } from "lucide-react";
import { useId, useMemo, useState, type ClipboardEvent, type FormEvent, type ReactNode } from "react";
import { useOp } from "../lib/api.ts";
import { cn } from "../lib/cn.ts";
import {
  check,
  createInput,
  hostsOf,
  moveDraft,
  newKey,
  parseDotEnv,
  providerLabels,
  summaries,
  systemLabels,
  updateInput,
  type Draft,
  type DraftProblems,
  type RepositoryDraft,
  type VariableDraft,
} from "../lib/draft.ts";
import { providerLabel, type Provider } from "../lib/sandbox-provider.ts";
import { problem } from "../lib/validate.ts";
import { GitHubButton } from "./github.tsx";
import { CredentialDialog } from "./credential-dialog.tsx";
import { Button } from "./ui/button.tsx";
import { ConfirmDialog } from "./ui/confirm.tsx";
import { Checkbox } from "./ui/checkbox.tsx";
import { Field, FieldError } from "./ui/field.tsx";
import { Input, Select, Textarea } from "./ui/input.tsx";
import { Segmented } from "./ui/segmented.tsx";
import { ErrorState } from "./ui/states.tsx";
import { Switch } from "./ui/switch.tsx";

type Section = "sandboxProvider" | "network" | "setupScript" | "variables" | "providers" | "system" | "resources";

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
  const account = useOp(accountGet, {}, { staleTime: 60_000 });
  const hosts = useOp(accountSandboxProviders, {}, { staleTime: 60_000 });
  const offerOf = (chosen: SandboxProviderId | null): SizeOffer =>
    chosen
      ? { provider: chosen, limits: hosts.data?.find(({ id }) => id === chosen)?.limits ?? null }
      : { provider: account.data?.sandboxAccount.provider ?? "e2b", limits: account.data?.sandboxAccount.limits ?? null };
  const offer = offerOf(draft.sandboxProvider);
  const refusedNetwork = networkProblem(offer.provider, { mode: draft.network.mode, hosts: hostsOf(draft) });
  const refusedSystem = systemProblem(offer.provider, draft.system);
  const recipe = useMemo(() => ({
    ...draft,
    name: environmentId ? initial.name : draft.name,
    variables: draft.variables.filter((variable) => variable.stored || variable.name.trim() || variable.value),
  }), [draft, environmentId, initial.name]);
  const [attempted, setAttempted] = useState(false);
  const [open, setOpen] = useState<Section | null>(null);
  const problems = useMemo(() => check(recipe), [recipe]);
  const summary = summaries(recipe);
  const dirty = useMemo(() => JSON.stringify(recipe) !== JSON.stringify(initial), [recipe, initial]);
  const blocker = useBlocker({
    disabled: !dirty || pending,
    shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && next.pathname !== "/sign-in",
    withResolver: true,
  });
  const shown: DraftProblems | null = attempted ? problems : null;

  const recipeProblem = () =>
    environmentId
      ? problem(environmentsUpdate.input, updateInput(environmentId, recipe))
      : problem(environmentsCreate.input, createInput(recipe));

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
    if (recipeProblem()) return;
    onSubmit(recipe);
  };

  const contractProblem = attempted ? recipeProblem() : null;

  const toggle = (section: Section) => (next: boolean) => setOpen(next ? section : open === section ? null : open);

  const nameField = (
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
  );

  return (
    <form onSubmit={submit} noValidate className="grid grid-cols-1">
      <ConfirmDialog
        open={blocker.status === "blocked"}
        onOpenChange={(open) => { if (!open) blocker.reset?.(); }}
        title="Discard unsaved changes?"
        description="Leaving this environment will discard your edits."
        confirmLabel="Discard changes"
        onConfirm={async () => blocker.proceed?.()}
      />
      {!environmentId && <div className="border-b p-5">{nameField}</div>}
      <div className="p-5">
        <Repositories
          dirty={dirty}
          repositories={draft.repositories}
          problems={shown?.repositories ?? {}}
          onChange={(repositories) => setDraft({ ...draft, repositories })}
        />
      </div>
      <div className="border-t">
        <Row
          icon={SquareTerminal}
          title="Setup script"
          summary={draft.setupScript.trim() ? summary.setupScript : "Install dependencies or run build commands"}
          open={open === "setupScript"}
          onOpenChange={toggle("setupScript")}
          invalid={Boolean(shown?.setupScript)}
        >
          <SetupScriptPanel value={draft.setupScript} error={shown?.setupScript ?? null} onChange={(setupScript) => setDraft({ ...draft, setupScript })} />
        </Row>
        <Row
          icon={Variable}
          title="Environment variables"
          summary={recipe.variables.length ? summary.variables : "Add variables and secrets for this environment"}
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
          icon={Server}
          title="Sandbox provider"
          summary={draft.sandboxProvider ? SANDBOX_PROVIDERS[draft.sandboxProvider].name : `Default (${SANDBOX_PROVIDERS[offer.provider].name})`}
          open={open === "sandboxProvider"}
          onOpenChange={toggle("sandboxProvider")}
          invalid={false}
        >
          <SandboxProviderPanel
            chosen={draft.sandboxProvider}
            byDefault={offerOf(null).provider}
            providers={hosts.data ?? []}
            loading={!account.data || !hosts.data}
            problem={refusedNetwork}
            onChange={(chosen) => setDraft(moveDraft(draft, chosen, offerOf))}
          />
        </Row>
        <Row
          icon={Globe}
          title="Network access"
          summary={summary.network}
          open={open === "network"}
          onOpenChange={toggle("network")}
          invalid={Boolean(shown?.hosts ?? refusedNetwork)}
        >
          <NetworkPanel draft={draft} provider={offer.provider} refusal={refusedNetwork} error={shown?.hosts ?? null} onChange={(network) => setDraft({ ...draft, network })} />
        </Row>
        <Row
          icon={Bot}
          title="Agent providers"
          summary={summary.providers}
          open={open === "providers"}
          onOpenChange={toggle("providers")}
          invalid={Boolean(shown?.providers)}
        >
          <ProvidersPanel draft={draft} error={shown?.providers ?? null} onChange={(providers) => setDraft({ ...draft, providers })} />
        </Row>
        <Row
          icon={Monitor}
          title="System"
          summary={systemLabels[draft.system].name}
          open={open === "system"}
          onOpenChange={toggle("system")}
          invalid={refusedSystem !== null}
        >
          <div className="grid gap-4">
            <Choices
              label="System"
              options={SANDBOX_SYSTEMS.map((system) => ({
                value: system,
                title: systemLabels[system].name,
                detail: systemLabels[system].detail,
                disabled: system !== draft.system && systemProblem(offer.provider, system) !== null,
              }))}
              value={draft.system}
              onChange={(system) => setDraft({ ...draft, system })}
            />
            {refusedSystem
              ? <FieldError>{refusedSystem}</FieldError>
              : SANDBOX_SYSTEMS.map((system) => systemProblem(offer.provider, system)).filter((problem) => problem !== null).map((problem) => (
                <p key={problem} className="text-xs text-muted-foreground">{problem}</p>
              ))}
          </div>
        </Row>
        <Row
          icon={Cpu}
          title="Sandbox size"
          summary={summary.resources}
          open={open === "resources"}
          onOpenChange={toggle("resources")}
          invalid={false}
        >
          <ResourcesPanel draft={draft} offer={offer} onChange={(resources) => setDraft({ ...draft, resources })} />
        </Row>
      </div>
      {(!environmentId || dirty || pending) && <div className="z-10 flex flex-wrap items-center justify-end gap-3 rounded-b-[10px] border-t bg-surface px-5 py-3 sm:sticky sm:bottom-0">
        <div className="mr-auto min-w-0 basis-full text-[12.5px] sm:basis-auto">
          {error ? (
            <ErrorState error={error} className="py-2" />
          ) : attempted && problems.count > 0 ? (
            <FieldError>Fix the {problems.count === 1 ? "field" : `${problems.count} fields`} marked above.</FieldError>
          ) : contractProblem ? (
            <FieldError>{contractProblem}</FieldError>
          ) : (
            <span className="text-muted-foreground">{environmentId ? "Changes apply to new threads after the build." : "Each thread gets its own sandbox."}</span>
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
      </div>}
    </form>
  );
}

function Row({
  icon: Icon,
  title,
  summary,
  open,
  onOpenChange,
  invalid,
  children,
}: {
  readonly icon: LucideIcon;
  readonly title: string;
  readonly summary: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly invalid: boolean;
  readonly children: ReactNode;
}) {
  return (
    <Collapsible.Root open={open} onOpenChange={onOpenChange} className="border-b last:border-b-0">
      <Collapsible.Trigger className="group flex min-h-14 w-full items-center gap-3 px-5 py-3 text-left outline-none transition-colors duration-100 hover:bg-muted/60 focus-visible:bg-muted/60">
        <Icon className="size-4 shrink-0 text-muted-foreground group-data-[panel-open]:text-foreground" />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 sm:flex-row sm:items-center sm:gap-4">
          <span className="shrink-0 text-[13px] font-medium">{title}</span>
          <span className={cn("min-w-0 text-xs sm:ml-auto sm:truncate sm:text-[13px]", invalid ? "text-danger" : "text-muted-foreground")}>{summary}</span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground motion-safe:transition-transform motion-safe:duration-150 group-data-[panel-open]:rotate-90" />
      </Collapsible.Trigger>
      <Collapsible.Panel className="h-[var(--collapsible-panel-height)] overflow-hidden motion-safe:transition-[height] motion-safe:duration-200 ease-[cubic-bezier(0.2,0,0,1)] data-[ending-style]:h-0 data-[starting-style]:h-0">
        <div className="px-5 pt-1 pb-5">{children}</div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

function Repositories({
  dirty,
  repositories,
  problems,
  onChange,
}: {
  readonly dirty: boolean;
  readonly repositories: readonly RepositoryDraft[];
  readonly problems: DraftProblems["repositories"];
  readonly onChange: (repositories: readonly RepositoryDraft[]) => void;
}) {
  const listId = useId();
  const [added, setAdded] = useState<string | null>(null);
  const [addingToken, setAddingToken] = useState(false);
  const credentials = useOp(credentialsList, {});
  const github = useOp(githubStatus, {});
  const hasToken = !github.data?.app && credentials.data?.some(({ name }) => name === "GITHUB_TOKEN");
  const available = useOp(repositoriesAvailable, {}, { enabled: Boolean(github.data && hasToken), staleTime: 60_000, retry: false });
  const update = (key: string, patch: Partial<RepositoryDraft>) =>
    onChange(repositories.map((repository) => (repository.key === key ? { ...repository, ...patch } : repository)));
  return (
    <div className="grid grid-cols-1 gap-3">
      <div className="flex items-center gap-3 text-[13px] font-medium">
        <BookMarked className="size-4 text-muted-foreground" /> Repositories
      </div>
      {hasToken && available.isError && <FieldError>Couldn’t list GitHub repositories. Check your token in Credentials.</FieldError>}
      {hasToken && available.data?.length ? (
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
          <div className="hidden grid-cols-[minmax(0,1fr)_120px_120px_28px] gap-2 text-[11.5px] sm:grid text-muted-foreground">
            <span>URL or owner/name</span>
            <span>Branch or ref</span>
            <span>Folder</span>
          </div>
          {repositories.map((repository) => {
            const issue = problems[repository.key];
            return (
              <div key={repository.key} className="grid gap-1">
                <div className="grid grid-cols-[1fr_1fr_28px] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_120px_120px_28px]">
                  <Input
                    aria-label="Repository URL"
                    autoFocus={repository.key === added}
                    value={repository.url}
                    list={available.data?.length ? listId : undefined}
                    placeholder="octocat/Hello-World"
                    spellCheck={false}
                    autoComplete="off"
                    aria-invalid={Boolean(issue?.url) || undefined}
                    className="col-span-3 font-mono text-[12.5px] sm:col-span-1"
                    onChange={(event) => update(repository.key, { url: event.target.value })}
                  />
                  <Input
                    aria-label="Branch or ref"
                    value={repository.ref}
                    placeholder="Default branch"
                    spellCheck={false}
                    aria-invalid={Boolean(issue?.ref) || undefined}
                    className="font-mono text-[12.5px]"
                    onChange={(event) => update(repository.key, { ref: event.target.value })}
                  />
                  <Input
                    aria-label="Folder"
                    value={repository.folder}
                    placeholder={repository.url.trim() ? folderFromUrl(repository.url.trim()) : "folder"}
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
        <p className="text-[13px] text-muted-foreground">Add repositories to clone into every new thread.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          onClick={() => {
            const key = newKey();
            setAdded(key);
            onChange([...repositories, { key, url: "", ref: "", folder: "" }]);
          }}
        >
          <Plus />
          Add by URL
        </Button>
        <GitHubButton dirty={dirty} onSelect={(name) => {
          const existing = repositories.find((repo) => githubName(repo.url.trim()) === name.toLowerCase());
          if (existing) return;
          const blank = repositories.find((repo) => !repo.url.trim());
          if (blank) update(blank.key, { url: name });
          else onChange([...repositories, { key: newKey(), url: name, ref: "", folder: "" }]);
        }} />
        {credentials.data && !hasToken && !github.data?.app && (
          <Button size="sm" variant="ghost" onClick={() => setAddingToken(true)}>
            <Lock /> Use a token
          </Button>
        )}
        {addingToken && <CredentialDialog editing={{ mode: "add", name: "GITHUB_TOKEN", fixedName: true }} onClose={() => setAddingToken(false)} />}
      </div>
    </div>
  );
}

function SandboxProviderPanel({ chosen, byDefault, providers, loading, problem, onChange }: {
  readonly chosen: SandboxProviderId | null;
  readonly byDefault: SandboxProviderId;
  readonly providers: readonly Provider[];
  readonly loading: boolean;
  readonly problem: string | null;
  readonly onChange: (chosen: SandboxProviderId | null) => void;
}) {
  const offered = providers.filter(({ id, configured }) => configured || id === chosen);
  return (
    <Field
      label="Provider"
      htmlFor="environment-sandbox-provider"
      error={problem}
      hint={<>Threads you already have stay where they are. Add a key for another provider in <Link to="/settings" className="text-info hover:underline">Settings</Link>.</>}
    >
      <Select
        id="environment-sandbox-provider"
        className="max-w-sm"
        value={chosen ?? ""}
        disabled={loading}
        onChange={(event) => onChange(offered.find(({ id }) => id === event.target.value)?.id ?? null)}
      >
        <option value="">Default ({SANDBOX_PROVIDERS[byDefault].name})</option>
        {offered.map((provider) => <option key={provider.id} value={provider.id}>{provider.configured ? providerLabel(provider) : `${provider.name} (no key)`}</option>)}
      </Select>
    </Field>
  );
}

function Choices<T extends string>({ label, options, value, onChange }: {
  readonly label: string;
  readonly options: ReadonlyArray<{ readonly value: T; readonly title: string; readonly detail: string; readonly disabled?: boolean }>;
  readonly value: T;
  readonly onChange: (value: T) => void;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-2 sm:grid-cols-2">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
          className={cn(
            "grid gap-0.5 rounded-lg px-3 py-2.5 text-left shadow-[inset_0_0_0_1px_var(--border)] outline-none transition-[box-shadow,background-color] duration-150 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/60 disabled:cursor-not-allowed disabled:opacity-60",
            value === option.value && "bg-muted/40 shadow-[inset_0_0_0_1.5px_var(--foreground)]",
          )}
        >
          <span className="text-[13px] font-medium">{option.title}</span>
          <span className="text-xs text-muted-foreground">{option.detail}</span>
        </button>
      ))}
    </div>
  );
}

function NetworkPanel({ draft, provider, refusal, error, onChange }: {
  readonly draft: Draft;
  readonly provider: SandboxProviderId;
  readonly refusal: string | null;
  readonly error: string | null;
  readonly onChange: (network: Draft["network"]) => void;
}) {
  const support = SANDBOX_PROVIDERS[provider].network;
  const { mode } = draft.network;
  return (
    <div className="grid gap-4">
      <Choices
        label="Network access"
        options={[
          { value: "full", title: "Full internet", detail: "Sandboxes can reach any host." },
          { value: "limited", title: "Limited", detail: "Allow listed hosts, agent APIs and repository hosts.", disabled: support === "open" && mode === "full" },
        ]}
        value={mode}
        onChange={(next) => onChange({ ...draft.network, mode: next })}
      />
      {support === "open" && draft.network.mode === "full" ? (
        <p className="text-xs text-muted-foreground">{SANDBOX_PROVIDERS[provider].name} cannot limit which hosts a sandbox reaches.</p>
      ) : null}
      {refusal ? <FieldError>{refusal}</FieldError> : null}
      {draft.network.mode === "limited" ? (
        <>
          <Field label="Allowed hosts" htmlFor="network-hosts" error={error} hint={support === "wildcards" ? "One per line. *.example.com allows its subdomains." : "One exact name per line."}>
            <Textarea
              id="network-hosts"
              value={draft.network.hosts}
              spellCheck={false}
              placeholder={support === "wildcards" ? "api.example.com\n*.internal.example.com" : "api.example.com\nregistry.example.com"}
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
      hint="Runs once per build in the workspace root. Use cd to enter a cloned repository."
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

function emptyVariable(): VariableDraft {
  return { key: newKey(), name: "", value: "", secret: false, stored: false };
}

function VariablesPanel({
  variables: entries,
  problems,
  onChange,
}: {
  readonly variables: readonly VariableDraft[];
  readonly problems: DraftProblems["variables"];
  readonly onChange: (variables: readonly VariableDraft[]) => void;
}) {
  const [first] = useState(emptyVariable);
  const variables = entries.length ? entries : [first];
  const [added, setAdded] = useState<string | null>(null);
  const update = (key: string, patch: Partial<VariableDraft>) =>
    onChange(variables.map((variable) => (variable.key === key ? { ...variable, ...patch } : variable)));

  const paste = (key: string) => (event: ClipboardEvent<HTMLInputElement>) => {
    const text = event.clipboardData.getData("text");
    if (!text.includes("=")) return;
    const rows = parseDotEnv(text);
    if (rows.length === 0) return;
    event.preventDefault();
    const index = variables.findIndex((variable) => variable.key === key);
    const current = variables[index];
    const replaceCurrent = current && !current.stored && !current.name && !current.value;
    const pasted = rows.map((row, position) => ({
      ...(replaceCurrent && position === 0 ? current : emptyVariable()),
      ...row,
    }));
    const next = [...variables];
    next.splice(index, replaceCurrent ? 1 : 0, ...pasted);
    onChange(next);
  };

  const add = () => {
    const row = emptyVariable();
    setAdded(row.key);
    onChange([...variables, row]);
  };

  return (
    <div className="grid gap-3">
      <p className="text-xs text-muted-foreground">Paste .env lines into a name field, then mark any secrets.</p>
      <div className="grid gap-2">
        <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,3fr)_64px_28px] gap-2 text-[11.5px] text-muted-foreground sm:grid">
          <span>Name</span>
          <span>Value</span>
          <span>Secret</span>
        </div>
        {variables.map((variable) => {
          const issue = problems[variable.key];
          const hidden = variable.secret && variable.stored;
          return (
            <div key={variable.key} className="grid gap-1">
              <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_64px_28px]">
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
                <div className="relative max-sm:col-start-1 max-sm:row-start-2">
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
                <div className="flex items-center justify-center gap-1.5 max-sm:col-start-2 max-sm:row-start-2">
                  <span className="text-xs text-muted-foreground sm:hidden">Secret</span>
                  <Switch
                    aria-label={`${variable.name || "Variable"} is a secret`}
                    checked={variable.secret}
                    onCheckedChange={(secret) => update(variable.key, { secret })}
                  />
                </div>
                <Button
                  size="icon"
                  variant="ghost"
                  className={cn("max-sm:justify-self-end", !entries.length && "invisible")}
                  aria-label={`Remove ${variable.name || "variable"}`}
                  onClick={() => onChange(variables.filter((other) => other.key !== variable.key))}
                >
                  <X />
                </Button>
              </div>
              {issue ? (
                <FieldError>
                  {[issue.name && `Name ${issue.name}`, issue.value && `${variable.stored && !variable.secret ? "The new variable value" : "Value"} ${issue.value}`]
                    .filter(Boolean)
                    .join(". ")}
                </FieldError>
              ) : !variable.secret && variable.stored ? (
                <p className="text-xs text-muted-foreground">Enter a new value to switch this secret to a variable.</p>
              ) : null}
            </div>
          );
        })}
      </div>
      <div>
        <Button size="sm" onClick={add}>
          <Plus />
          Add variable
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        These values apply only to this environment and override shared secrets with the same name. Secrets stay hidden after saving.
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

function ResourcesPanel({ draft, offer: { provider, limits: known }, onChange }: {
  readonly draft: Draft;
  readonly offer: SizeOffer;
  readonly onChange: (resources: Draft["resources"]) => void;
}) {
  const limits = known ?? SANDBOX_PROVIDERS[provider].limits;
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
  const refusal = sizeProblem(limits, draft.resources, provider);
  const fixed = fixedSizes(provider, limits);
  if (fixed) {
    const shapes = shapesOf(fixed);
    const disks = disksOf(fixed, draft.resources);
    const picksDisk = shapes.length < fixed.length;
    const describe = picksDisk ? describeShape : describeSize;
    const current = picksDisk
      ? shapes.findIndex((shape) => shape.cpus === cpus && shape.memoryGb === memoryGb)
      : shapes.findIndex((shape) => sameSize(shape, draft.resources));
    return (
      <div className="grid gap-4">
        <Field label="Size" htmlFor="sandbox-size">
          <Select id="sandbox-size" className="max-w-sm" value={current} onChange={(event) => onChange(withShape(fixed, shapes[Number(event.target.value)]!, diskGb))}>
            {current < 0 ? <option value={-1} disabled>{describe(draft.resources)}</option> : null}
            {shapes.map((shape, index) => <option key={index} value={index}>{describe(shape)}</option>)}
          </Select>
        </Field>
        {picksDisk && disks.length ? (
          <Field label="Disk">
            <Segmented
              label="Disk"
              options={withCurrent(disks, diskGb).map((value) => ({ value, label: `${value} GB` }))}
              value={diskGb}
              onChange={(value) => onChange({ ...draft.resources, diskGb: value })}
            />
          </Field>
        ) : null}
        {refusal ? <FieldError>{refusal}</FieldError> : null}
      </div>
    );
  }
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
      {refusal ? <FieldError>{refusal}</FieldError> : null}
    </div>
  );
}
