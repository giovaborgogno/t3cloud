import {
  accountGet, accountSetSandboxKey, buildsStart, connectionsList, credentialsList,
  environmentsGet, environmentsList, githubStatus, providersList,
} from "@berth/contract";
import { Link, Navigate } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, Box, Check, ChevronRight, Link2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { GitHubIcon } from "../components/github-icon.tsx";
import { startGitHub } from "../lib/github.ts";
import { ConnectButton } from "../components/connect.tsx";
import { CredentialDialog } from "../components/credential-dialog.tsx";
import { SignInDialog } from "../components/provider-sign-in.tsx";
import { Button, buttonVariants } from "../components/ui/button.tsx";
import { Input } from "../components/ui/input.tsx";
import { Spinner } from "../components/ui/spinner.tsx";
import { ErrorState, Loading } from "../components/ui/states.tsx";
import { useOp, useOpMutation } from "../lib/api.ts";
import { isBuilding } from "../lib/build.ts";
import { cn } from "../lib/cn.ts";
import { providerLabels } from "../lib/draft.ts";
import { apiKeys, isFirstEnvironment, setupStage, type Agent } from "../lib/onboarding.ts";

const dismissed = new Set<string>();
const preference = (userId: string) => `berth.onboarding.dismissed.${userId}`;

function skip(userId: string) {
  dismissed.add(userId);
  try {
    localStorage.setItem(preference(userId), "1");
  } catch {}
}

function skipped(userId: string) {
  try {
    return dismissed.has(userId) || localStorage.getItem(preference(userId)) === "1";
  } catch {
    return dismissed.has(userId);
  }
}

export function FirstVisit({ userId, children }: { userId: string; children: ReactNode }) {
  const check = !skipped(userId);
  const environments = useOp(environmentsList, {}, { enabled: check });
  const candidate = check && environments.data && isFirstEnvironment(environments.data);
  const connections = useOp(connectionsList, {}, { enabled: Boolean(candidate) });
  if ((check && environments.isPending) || (candidate && connections.isPending)) return <Loading className="h-dvh justify-center" />;
  if (candidate && connections.data?.length === 0) return <Navigate to="/onboarding" replace />;
  return children;
}

function Harbor({ step }: { step: ReturnType<typeof setupStage>["step"] }) {
  const position = step === "cloud" ? 48 : step === "agent" ? 101 : step === "github" ? 148 : step === "ready" ? 207 : 177;
  return (
    <svg viewBox="0 0 300 76" className="mx-auto mb-5 w-full max-w-[300px]" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <g className="text-muted-foreground" opacity=".45">
        <path d="M9 55h16m8 0h234m9 0h15M42 62h37m14 5h14m51-6h29m46 4h17M113 60h12m79 10h11" />
        <path d="M7 29h24m-23 0a6 6 0 0 1 6-6 9 9 0 0 1 17 6M121 29h33m-30 0a6 6 0 0 1 6-6 10 10 0 0 1 19 6" />
        <path d="M65 14q4 0 6 4 2-4 6-4m7-6q3 0 5 3 1-3 5-3" />
      </g>
      <path d="M235 55v-9h40m-33 0v9m23-9v9m-15-9V16" strokeWidth="1.6" />
      <path d="M250 16l17 5-17 5Z" fill="currentColor" className={step === "ready" ? "text-success" : "text-muted-foreground"} />
      <g style={{ transform: `translateX(${position}px)` }} className="motion-safe:transition-transform motion-safe:duration-700 motion-safe:ease-out">
        <path d="M-17 47h35l-6 8h-23Z" className="fill-background" strokeWidth="2" />
        <path d="M-2 47V13l17 28H-2m-5-15-10 15h10Z" strokeWidth="2" className="fill-background" />
      </g>
    </svg>
  );
}

function CloudKey() {
  const [key, setKey] = useState("");
  const save = useOpMutation(accountSetSandboxKey, { invalidates: [accountGet, environmentsGet, environmentsList] });
  return (
    <form className="grid gap-3 text-left" onSubmit={(event) => {
      event.preventDefault();
      if (!save.isPending && key.trim().length >= 8) save.mutate({ apiKey: key.trim() });
    }}>
      <div className="flex items-center justify-between text-[13px]">
        <label htmlFor="e2b-key" className="font-medium">E2B API key</label>
        <a className="inline-flex items-center gap-1 text-info hover:underline" href="https://e2b.dev/dashboard?tab=keys" target="_blank" rel="noreferrer">
          Get a key <ArrowUpRight className="size-3.5" />
        </a>
      </div>
      <Input id="e2b-key" type="password" autoComplete="off" placeholder="e2b_…" className="h-11 rounded-lg font-mono"
        maxLength={512} value={key} disabled={save.isPending} aria-invalid={Boolean(save.error)}
        onChange={(event) => { setKey(event.target.value); if (save.error) save.reset(); }} />
      {save.error && <ErrorState error={save.error} />}
      <Button type="submit" variant="primary" className="h-11 rounded-lg" disabled={key.trim().length < 8} pending={save.isPending}>
        {save.isPending ? "Checking key" : <>Connect E2B <ArrowRight /></>}
      </Button>
    </form>
  );
}

function AgentChoice({ available, personal }: { available: Agent[]; personal: boolean }) {
  const [selected, setSelected] = useState<Agent>();
  return (
    <div className="grid gap-3">
      {available.map((agent) => (
        <button key={agent} type="button" onClick={() => setSelected(agent)}
          className="group flex items-center gap-4 rounded-xl bg-surface px-5 py-4 text-left shadow-card outline-none transition-[background-color,scale] duration-150 ease-out hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring active:scale-[0.98]">
          <img alt="" className={cn("size-7", agent === "codex" && "dark:invert")} src={`/providers/${agent}.svg`} />
          <div className="flex-1">
            <div className="font-medium">{providerLabels[agent].name}</div>
            <div className="text-[13px] text-muted-foreground">{personal
              ? agent === "codex" ? "Sign in with ChatGPT" : "Sign in with Claude"
              : agent === "codex" ? "Use an OpenAI API key" : "Use an Anthropic API key"}</div>
          </div>
          <ChevronRight className="size-4 text-muted-foreground motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5" />
        </button>
      ))}
      {selected && (personal
        ? <SignInDialog agent={selected} close={() => setSelected(undefined)} />
        : <CredentialDialog editing={{ mode: "add", fixedName: true, name: apiKeys[selected] }} onClose={() => setSelected(undefined)} />)}
    </div>
  );
}

function GitHubStep({ registered, onSkip }: { registered: boolean; onSkip: () => void }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <div className="grid gap-3">
      {error ? <ErrorState error={error} /> : null}
      <Button variant="primary" className="h-11 rounded-lg" pending={pending} onClick={async () => {
        setPending(true);
        setError(null);
        try {
          await startGitHub({ action: registered ? "identify" : "register" });
        } catch (failure) {
          setError(failure);
          setPending(false);
        }
      }}>
        {!pending && <GitHubIcon />} {registered ? "Authorize GitHub account" : "Connect GitHub"} <ArrowUpRight />
      </Button>
      <Button variant="ghost" className="h-11" disabled={pending} onClick={onSkip}>Skip for now</Button>
    </div>
  );
}

export function OnboardingPage() {
  const account = useOp(accountGet, {}, { staleTime: 60_000 });
  const environment = useOp(environmentsGet, { id: "default" }, {
    refetchInterval: (query) => isBuilding(query.state.data?.build ?? null) ? 2000 : false,
  });
  const accounts = useOp(providersList, {});
  const credentials = useOp(credentialsList, {});
  const connections = useOp(connectionsList, {});
  const github = useOp(githubStatus, {}, { retry: false });
  const [skipGitHub, setSkipGitHub] = useState(false);
  const rebuild = useOpMutation(buildsStart, { invalidates: [environmentsGet, environmentsList] });
  const failed = [account, environment, accounts, credentials, connections].find((query) => query.isError);
  const dismiss = () => { if (account.data) skip(account.data.user.id); };
  const exit = <Link to="/environments" onClick={dismiss} className={buttonVariants({ variant: "ghost", className: "mt-5 h-11" })}>Skip setup</Link>;

  if (failed) return (
    <main className="mx-auto w-full max-w-md px-6 pt-[12vh] text-center">
      <ErrorState error={failed.error} onRetry={() => failed.refetch()} />
      {exit}
    </main>
  );
  if (!account.data || !environment.data || !accounts.data || !credentials.data || !connections.data || github.isPending) {
    return <Loading className="justify-center pt-[20vh]" />;
  }

  const env = environment.data;
  const paired = connections.data.length > 0;
  const githubPreference = account.data.user.id + ".github";
  const stage = setupStage(account.data.sandboxAccount.configured, env, accounts.data, credentials.data, github.data && {
    login: github.data.login,
    skipped: paired || skipGitHub || skipped(githubPreference),
  });
  const personal = accounts.data.enabled;
  const ready = stage.step === "ready";
  const canChoose = stage.step === "agent" && stage.available.length > 0;
  const agent = stage.provider && providerLabels[stage.provider].name;
  const heading = {
    cloud: "Connect your E2B account",
    agent: canChoose ? "Choose your first agent" : "Enable an agent",
    github: "Connect GitHub",
    building: "Preparing your environment",
    retry: env.build ? "Your build stopped" : "Start your first build",
    ready: paired ? "You’re all set" : "Your environment is ready",
  }[stage.step];
  const description = {
    cloud: "E2B runs each thread in its own sandbox.",
    agent: !canChoose ? "Enable Codex or Claude Code in your environment, then come back to finish setup."
      : personal ? "Sign in once for all your new T3 Code threads."
      : "Choose an agent and add its API key.",
    github: "Clone repos, open pull requests and check Actions from your threads.",
    building: "Your agent is connected. We’re finishing the build.",
    retry: "Your credentials are saved. Retry or check the build logs.",
    ready: paired ? `Start a ${agent} thread in the ${env.name} project in T3 Code.`
      : `Connect T3 Code to start your first ${agent} thread.`,
  }[stage.step];
  const openEnvironment = (
    <Link to="/environments/$environmentId" params={{ environmentId: env.id }} onClick={dismiss}
      className={buttonVariants({ variant: (ready && paired) || (stage.step === "agent" && !canChoose) ? "primary" : "ghost", className: "h-11 rounded-lg" })}>
      {ready ? "Configure environment" : "Open environment"} <ArrowRight />
    </Link>
  );
  return (
    <main className="mx-auto w-full max-w-[456px] px-6 pt-[clamp(12px,8vh,100px)] pb-12 text-center">
      <Harbor step={stage.step} />
      <div aria-live="polite" aria-atomic="true" className="mb-7 grid gap-2">
        <h1 className="text-[25px] leading-tight font-semibold tracking-[-0.035em]">{heading}</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>
      </div>
      {stage.step === "cloud" ? <CloudKey /> : stage.step === "agent" ? (
        canChoose ? <AgentChoice available={stage.available} personal={personal} /> : openEnvironment
      ) : stage.step === "github" ? (
        <GitHubStep registered={Boolean(github.data?.app)} onSkip={() => {
          skip(githubPreference);
          setSkipGitHub(true);
        }} />
      ) : (
        <div className="grid gap-3">
          <div className="mb-2 divide-y rounded-xl bg-surface px-4 text-[13px] shadow-card">
            <div className="flex items-center gap-2.5 py-3.5">
              <img alt="" className={cn("size-5", stage.provider === "codex" && "dark:invert")} src={`/providers/${stage.provider}.svg`} />
              <span className="mr-auto font-medium">{providerLabels[stage.provider].name}</span>
              <span className="text-muted-foreground">{stage.personal ? "Connected" : "Key saved"}</span>
              <Check className="size-4 text-success" />
            </div>
            {github.data?.login && <div className="flex items-center gap-2.5 py-3.5">
              <span className="size-5"><GitHubIcon /></span>
              <span className="mr-auto font-medium">GitHub</span>
              <span className="truncate text-muted-foreground">@{github.data.login}</span>
              <Check className="size-4 shrink-0 text-success" />
            </div>}
            <div className="flex items-center gap-2.5 py-3.5">
              <Box className="size-5" /><span className="mr-auto font-medium">{env.name}</span>
              {ready ? <><span className="text-muted-foreground">Ready</span><Check className="size-4 text-success" /></>
                : stage.step === "building" ? <><span className="text-muted-foreground">{env.build?.status === "queued" ? "Queued" : "Building"}</span><Spinner /></>
                : <span className="text-danger">{env.build?.status === "failed" ? "Build failed" : "Not ready"}</span>}
            </div>
            {ready && paired && <div className="flex items-center gap-2.5 py-3.5">
              <Link2 className="size-5" /><span className="mr-auto font-medium">T3 Code</span><span className="text-muted-foreground">Paired</span><Check className="size-4 text-success" />
            </div>}
          </div>
          {stage.step === "retry" && (
            <>
              {env.build?.error && <ErrorState className="text-left wrap-anywhere" error={new Error(env.build.error)} />}
              {rebuild.error && <ErrorState error={rebuild.error} />}
              <Button variant="primary" className="h-11 rounded-lg" pending={rebuild.isPending} onClick={() => rebuild.mutate({ environmentId: env.id })}>
                {env.build ? "Retry build" : "Start build"}
              </Button>
            </>
          )}
          {ready && !paired && <ConnectButton variant="primary" className="h-11 rounded-lg" />}
          {openEnvironment}
        </div>
      )}
      {canChoose && env.build?.status === "failed" && (
        <div role="alert" className="mt-5 text-[13px] text-danger">
          Build failed. <Link className="underline" to="/environments/$environmentId" params={{ environmentId: env.id }}>View logs</Link>
        </div>
      )}
      {(stage.step === "cloud" || canChoose) && exit}
    </main>
  );
}
