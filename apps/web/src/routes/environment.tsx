import { Tabs } from "@base-ui/react/tabs";
import {
  connectionsList,
  buildsLogs,
  buildsStart,
  environmentsDelete,
  environmentsGet,
  environmentsList,
  environmentsUpdate,
  threadsDelete,
  threadsList,
  threadsSleep,
  threadsWake,
  type Environment,
  type OutputOf,
  type Thread,
} from "@t3cloud/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useParams } from "@tanstack/react-router";
import { Box, Check, ChevronRight, Moon, Pencil, Plus, RotateCw, Sun, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AgentSetupNotice, useAgentSetup } from "../components/agent-setup.tsx";
import { ConnectButton } from "../components/connect.tsx";
import { EnvironmentForm } from "../components/environment-form.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card, CardHeader, PageHeader } from "../components/ui/card.tsx";
import { ConfirmDialog } from "../components/ui/confirm.tsx";
import { Input } from "../components/ui/input.tsx";
import { Empty, ErrorState, Loading } from "../components/ui/states.tsx";
import { Badge, Status } from "../components/ui/status.tsx";
import { call, errorMessage, opKey, useOp, useOpMutation } from "../lib/api.ts";
import { buildState, isBuilding, sandboxState } from "../lib/build.ts";
import { hasPairedApp } from "../lib/connections.ts";
import { draftFrom, updateInput } from "../lib/draft.ts";
import { isDefaultEnvironment } from "../lib/onboarding.ts";
import { ago, exactTime } from "../lib/time.ts";

type EnvironmentValue = (typeof Environment)["Type"];
type ThreadValue = (typeof Thread)["Type"];
type LogPage = OutputOf<typeof buildsLogs>;

export function EnvironmentPage() {
  const { environmentId } = useParams({ strict: false }) as { environmentId: string };
  const environment = useOp(
    environmentsGet,
    { id: environmentId },
    { refetchInterval: (query) => (isBuilding(query.state.data?.build ?? null) ? 2_000 : 15_000) },
  );

  if (environment.isPending) return <Loading />;
  if (environment.isError)
    return (
      <>
        <Crumbs name="Environment" />
        <ErrorState error={environment.error} onRetry={() => environment.refetch()} />
      </>
    );
  return <EnvironmentView key={environment.data.id} environment={environment.data} />;
}

function Crumbs({ name }: { readonly name: string }) {
  return (
    <div className="mb-5 flex items-center gap-2 text-[13px] text-muted-foreground">
      <Link to="/environments" className="hover:text-foreground">
        Environments
      </Link>
      <ChevronRight className="size-3 shrink-0" />
      <span className="truncate">{name}</span>
      <Link to="/environments/new" className="ml-auto flex shrink-0 items-center gap-1 text-foreground md:hidden">
        <Plus className="size-4" /> New environment
      </Link>
    </div>
  );
}

function EnvironmentTitle({ environment }: { environment: EnvironmentValue }) {
  const [name, setName] = useState<string | null>(null);
  const pencil = useRef<HTMLButtonElement>(null);
  const finish = () => {
    setName(null);
    requestAnimationFrame(() => pencil.current?.focus());
  };
  const rename = useOpMutation(environmentsUpdate, {
    invalidates: [environmentsList, environmentsGet],
    onSuccess: finish,
  });
  const save = () => {
    const next = name?.trim();
    if (!next || rename.isPending) return;
    if (next === environment.name) return finish();
    rename.mutate({ id: environment.id, name: next });
  };
  return (
    <span className="grid gap-1">
      <span className="flex min-w-0 items-center gap-1">
        <Box className="mr-1 size-5 shrink-0" />
        {name === null ? (
          <>
            <span className="truncate">{environment.name}</span>
            <Button ref={pencil} size="icon" variant="ghost" aria-label="Rename environment" title="Rename environment"
              onClick={() => { rename.reset(); setName(environment.name); }}>
              <Pencil />
            </Button>
            {isDefaultEnvironment(environment) && environment.name !== "default" && <Badge>Default</Badge>}
          </>
        ) : (
          <>
            <Input autoFocus aria-label="Environment name" maxLength={64} spellCheck={false} autoComplete="off"
              className="w-52 text-base font-medium" value={name} disabled={rename.isPending} aria-invalid={rename.isError}
              onFocus={(event) => event.target.select()}
              onChange={(event) => { setName(event.target.value); if (rename.isError) rename.reset(); }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter") save();
                if (event.key === "Escape") finish();
              }} />
            <Button size="icon" aria-label="Save name" title="Save name" pending={rename.isPending}
              disabled={!name.trim()} onClick={save}>
              {!rename.isPending && <Check />}
            </Button>
            <Button size="icon" variant="ghost" aria-label="Cancel rename" title="Cancel rename" disabled={rename.isPending} onClick={finish}>
              <X />
            </Button>
          </>
        )}
      </span>
      {name !== null && rename.error && <span role="alert" className="text-xs font-normal text-danger">{errorMessage(rename.error)}</span>}
    </span>
  );
}

function EnvironmentView({ environment }: { readonly environment: EnvironmentValue }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [deleting, setDeleting] = useState(false);
  const [panel, setPanel] = useState("config");
  const connections = useOp(connectionsList, {});
  const setup = useAgentSetup(environment.id);
  const refresh = () => queryClient.invalidateQueries({ queryKey: [environmentsGet.id] });
  const rebuild = useOpMutation(buildsStart, { invalidates: [environmentsGet, environmentsList] });
  const update = useOpMutation(environmentsUpdate, {
    invalidates: [environmentsList],
    onSuccess: (updated) => queryClient.setQueryData(opKey(environmentsGet, { id: environment.id }), updated),
  });
  const initial = useMemo(() => draftFrom(environment), [environment]);
  const state = buildState(environment.build);
  const build = environment.build;
  const tab = "relative flex h-11 items-center gap-1.5 text-[13px] font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[active]:text-foreground data-[active]:after:absolute data-[active]:after:inset-x-0 data-[active]:after:bottom-0 data-[active]:after:h-0.5 data-[active]:after:bg-foreground";

  return (
    <>
      <Crumbs name={environment.name} />
      <PageHeader
        title={<EnvironmentTitle environment={environment} />}
        description={
          <span className="flex flex-wrap items-center gap-2" role="status">
            <Status tone={state.tone} live={state.live}>
              {state.label}
            </Status>
            {build && <button type="button" className="hover:text-foreground hover:underline" onClick={() => setPanel("logs")}>
              Build #{build.number} · {ago(build.finishedAt ?? build.createdAt)}
            </button>}
            {environment.readyBuild && environment.readyBuild.id !== environment.build?.id ? (
              <span>· threads start from build #{environment.readyBuild.number}</span>
            ) : null}
          </span>
        }
        action={
          <>
            {environment.repositories.length > 0 && environment.readyBuild && setup.button()}
            <Button onClick={() => rebuild.mutate({ environmentId: environment.id })} pending={rebuild.isPending} disabled={isBuilding(environment.build)}>
              {rebuild.isPending ? null : <RotateCw />}
              Rebuild
            </Button>
            {connections.data && !hasPairedApp(connections.data) && <ConnectButton variant="primary" />}
          </>
        }
      />
      {rebuild.error ? <ErrorState className="mb-4" error={rebuild.error} /> : null}
      {setup.error ? <ErrorState className="mb-4" error={setup.error} /> : null}
      {setup.started && <AgentSetupNotice name={environment.name} />}
      {build?.status === "failed" && panel !== "logs" && (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-danger-soft px-4 py-3 text-[13px]">
          Build #{build.number} failed.
          <Button size="sm" onClick={() => setPanel("logs")}>View logs</Button>
        </div>
      )}
      <Tabs.Root value={panel} onValueChange={(value) => setPanel(String(value))}>
        <Tabs.List aria-label="Environment" className="mb-5 flex gap-5 border-b sm:gap-7">
          <Tabs.Tab className={tab} value="config">Configuration</Tabs.Tab>
          <Tabs.Tab className={tab} value="threads">Sandboxes <Badge>{environment.threads}</Badge></Tabs.Tab>
          <Tabs.Tab className={tab} value="logs">Build logs</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="config" keepMounted>
          <Card>
            <EnvironmentForm
              key={JSON.stringify({ ...initial, name: undefined })}
              initial={initial}
              environmentId={environment.id}
              submitLabel="Save and rebuild"
              pending={update.isPending}
              error={update.error}
              onSubmit={(draft) => update.mutate(updateInput(environment.id, draft))}
            />
          </Card>
          {!isDefaultEnvironment(environment) && <div className="mt-5 flex justify-end">
            <Button variant="ghost" size="sm" className="hover:bg-danger-soft hover:text-danger" onClick={() => setDeleting(true)}>
              <Trash2 /> Delete environment
            </Button>
          </div>}
        </Tabs.Panel>
        <Tabs.Panel value="threads"><SandboxesCard environment={environment} /></Tabs.Panel>
        <Tabs.Panel value="logs"><BuildCard environment={environment} onChanged={refresh} /></Tabs.Panel>
      </Tabs.Root>
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${environment.name}?`}
        description={
          environment.threads > 0
            ? `This deletes its ${environment.threads === 1 ? "thread and that thread's sandbox and history" : `${environment.threads} threads with their sandboxes and history`}, its builds and its secrets. It can't be undone.`
            : "This deletes its builds, snapshots and secrets. It can't be undone."
        }
        confirmLabel="Delete environment"
        onConfirm={async () => {
          await call(environmentsDelete, { id: environment.id });
          queryClient.removeQueries({ queryKey: [environmentsGet.id] });
          await queryClient.invalidateQueries({ queryKey: [environmentsList.id] });
          await navigate({ to: "/environments", ignoreBlocker: true });
        }}
      />
    </>
  );
}

function BuildCard({ environment, onChanged }: { readonly environment: EnvironmentValue; readonly onChanged: () => void }) {
  const build = environment.build;
  const state = buildState(build);
  return (
    <Card>
      <CardHeader
        title={build ? `Build #${build.number}` : "Build"}
        description={
          build ? (
            <span className="flex flex-wrap items-center gap-x-2">
              <Status tone={state.tone} live={state.live}>
                {state.label}
              </Status>
              <span title={exactTime(build.createdAt)}>· started {ago(build.createdAt)}</span>
              {build.finishedAt ? <span title={exactTime(build.finishedAt)}>· finished {ago(build.finishedAt)}</span> : null}
            </span>
          ) : (
            "This environment has not been built yet."
          )
        }
      />
      {build?.error ? <ErrorState className="mx-4 mt-3" error={new Error(build.error)} /> : null}
      {build ? <BuildLog buildId={build.id} live={isBuilding(build)} onDone={onChanged} /> : (
        <Empty title="No build yet">Save the configuration or press Rebuild to start one.</Empty>
      )}
    </Card>
  );
}

function BuildLog({ buildId, live, onDone }: { readonly buildId: string; readonly live: boolean; readonly onDone: () => void }) {
  const queryClient = useQueryClient();
  const key = ["build-log", buildId];
  const log = useQuery<LogPage, Error>({
    queryKey: key,
    queryFn: async () => {
      const previous = queryClient.getQueryData<LogPage>(key);
      const page = await call(buildsLogs, { id: buildId, after: previous?.cursor ?? 0 });
      return { lines: [...(previous?.lines ?? []), ...page.lines], cursor: page.cursor, done: page.done };
    },
    staleTime: Infinity,
    refetchInterval: (query) => (query.state.data?.done ? false : 1_000),
  });
  const done = log.data?.done ?? false;
  const wasLive = useRef(live);
  useEffect(() => {
    if (done && wasLive.current) onDone();
    wasLive.current = !done;
  }, [done, onDone]);

  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const count = log.data?.lines.length ?? 0;
  useEffect(() => {
    const element = scroller.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  }, [count]);

  return (
    <div className="p-3">
      <div
        ref={scroller}
        onScroll={(event) => {
          const element = event.currentTarget;
          pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 24;
        }}
        className="max-h-[58vh] min-h-24 overflow-auto rounded-lg bg-[oklch(0.17_0_0)] px-3 py-2.5 font-mono text-[12px] leading-[1.6] text-[oklch(0.86_0_0)] shadow-[inset_0_0_0_1px_oklch(1_0_0/0.06)]"
      >
        {log.isPending ? (
          <span className="text-[oklch(0.6_0_0)]">Loading log…</span>
        ) : log.isError ? (
          <span className="text-[oklch(0.72_0.16_25)]">{errorMessage(log.error)}</span>
        ) : log.data.lines.length === 0 ? (
          <span className="text-[oklch(0.6_0_0)]">{done ? "This build wrote no log." : "Waiting for output…"}</span>
        ) : (
          log.data.lines.map((line) => (
            <div key={line.sequence} className="grid grid-cols-[auto_1fr] gap-3">
              <span className="text-[oklch(0.5_0_0)] tabular-nums select-none" title={exactTime(line.at)}>
                {new Date(line.at).toLocaleTimeString([], { hour12: false })}
              </span>
              <span className="break-all whitespace-pre-wrap">{line.text}</span>
            </div>
          ))
        )}
        {!done && !log.isPending && !log.isError ? (
          <div className="mt-1 flex items-center gap-2 text-[oklch(0.6_0_0)]">
            <span className="size-1.5 rounded-full bg-[oklch(0.7_0.12_250)] animate-pulse-dot" />
            running
          </div>
        ) : null}
      </div>
    </div>
  );
}

function SandboxesCard({ environment }: { readonly environment: EnvironmentValue }) {
  const threads = useOp(
    threadsList,
    { environmentId: environment.id },
    {
      refetchInterval: (query) =>
        query.state.data?.some((thread) => sandboxState(thread.sandbox?.state ?? null).live) ? 2_000 : 10_000,
    },
  );
  return (
    <Card>
      <CardHeader
        title="One sandbox per thread"
        description="Each T3 Code thread runs in its own isolated micro-VM. It sleeps when idle and keeps its files."
      />
      {threads.isPending ? (
        <Loading />
      ) : threads.isError ? (
        <ErrorState className="m-3" error={threads.error} onRetry={() => threads.refetch()} />
      ) : threads.data.length === 0 ? (
        <Empty title="No sandboxes yet">
          Start a thread in T3 Code under {environment.repositories.length > 1 ? environment.name + " / " + environment.repositories[0].folder : environment.name} to create a sandbox.
        </Empty>
      ) : (
        <ul>
          {threads.data.map((thread) => (
            <ThreadRow key={thread.id} thread={thread} latest={environment.readyBuild?.number ?? null} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function ThreadRow({ thread, latest }: { readonly thread: ThreadValue; readonly latest: number | null }) {
  const queryClient = useQueryClient();
  const [deleting, setDeleting] = useState(false);
  const settle = (updated: ThreadValue) => {
    queryClient.setQueryData<ThreadValue[]>(opKey(threadsList, { environmentId: thread.environmentId }), (threads) =>
      threads?.map((other) => (other.id === updated.id ? updated : other)),
    );
    void queryClient.invalidateQueries({ queryKey: [environmentsList.id] });
  };
  const sleep = useOpMutation(threadsSleep, { onSuccess: settle });
  const wake = useOpMutation(threadsWake, { onSuccess: settle });
  const state = sandboxState(thread.sandbox?.state ?? null);
  const sandbox = thread.sandbox;
  const failure = sleep.error ?? wake.error;
  const older = latest !== null && thread.buildNumber !== null && thread.buildNumber < latest;
  return (
    <li className="border-b px-4 py-2.5 last:border-0">
      <div className="flex items-center gap-3">
        <Box aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[13px] font-medium">{thread.title || "Untitled thread"}</span>
            {thread.buildNumber !== null ? <Badge>Build #{thread.buildNumber}</Badge> : null}
            {older ? <span className="text-xs text-muted-foreground">older build</span> : null}
            {thread.archived ? <span className="text-xs text-muted-foreground">archived</span> : null}
          </div>
          <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
            <Status tone={state.tone} live={state.live} className="text-xs">
              {state.label}
            </Status>
            <span title={exactTime(thread.lastActiveAt)}>· active {ago(thread.lastActiveAt)}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {sandbox?.state === "awake" ? (
            <Button size="sm" onClick={() => sleep.mutate({ id: thread.id })} pending={sleep.isPending}>
              {sleep.isPending ? null : <Moon />}
              Sleep
            </Button>
          ) : sandbox?.state === "asleep" || sandbox?.state === "failed" ? (
            <Button size="sm" onClick={() => wake.mutate({ id: thread.id })} pending={wake.isPending}>
              {wake.isPending ? null : <Sun />}
              Wake
            </Button>
          ) : null}
          <Button size="icon" variant="ghost" aria-label="Delete thread" title="Delete thread" onClick={() => setDeleting(true)}>
            <Trash2 />
          </Button>
        </div>
      </div>
      {sandbox?.lastError ? <p className="mt-1.5 text-xs text-danger">{sandbox.lastError}</p> : null}
      {failure ? <p className="mt-1.5 text-xs text-danger">{errorMessage(failure)}</p> : null}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title="Delete this thread?"
        description="Its sandbox is deleted, and the thread's history with it. It can't be undone."
        confirmLabel="Delete thread"
        onConfirm={async () => {
          await call(threadsDelete, { id: thread.id });
          await queryClient.invalidateQueries({ queryKey: [threadsList.id] });
          await queryClient.invalidateQueries({ queryKey: [environmentsList.id] });
        }}
      />
    </li>
  );
}
