import { connectionsList, environmentsList } from "@t3cloud/contract";
import { Link, useNavigate } from "@tanstack/react-router";
import { Box, ChevronRight, Plus } from "lucide-react";
import { ConnectButton } from "../components/connect.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card, PageHeader } from "../components/ui/card.tsx";
import { Empty, ErrorState, Loading } from "../components/ui/states.tsx";
import { Status } from "../components/ui/status.tsx";
import { useOp } from "../lib/api.ts";
import { buildState, isBuilding } from "../lib/build.ts";
import { hasPairedApp } from "../lib/connections.ts";
import { isFirstEnvironment } from "../lib/onboarding.ts";
import { ago, exactTime } from "../lib/time.ts";

export function EnvironmentsPage() {
  const navigate = useNavigate();
  const connections = useOp(connectionsList, {});
  const paired = connections.data && hasPairedApp(connections.data);
  const environments = useOp(environmentsList, {}, {
    refetchInterval: (query) => (query.state.data?.some((environment) => isBuilding(environment.build)) ? 3_000 : 15_000),
  });

  return (
    <>
      <PageHeader
        title="Environments"
        description="Choose an environment to configure its sandboxes and manage threads."
        action={
          <>
            {paired === false && environments.data && isFirstEnvironment(environments.data)
              ? <Button onClick={() => navigate({ to: "/onboarding" })}>Resume setup</Button>
              : !paired && <ConnectButton />}
            <Button variant="primary" onClick={() => navigate({ to: "/environments/new" })}>
              <Plus />
              New environment
            </Button>
          </>
        }
      />
      <Card>
        {environments.isPending ? (
          <Loading />
        ) : environments.isError ? (
          <ErrorState className="m-3" error={environments.error} onRetry={() => environments.refetch()} />
        ) : environments.data.length === 0 ? (
          <Empty
            title="No environments yet"
            action={
              <Button variant="primary" onClick={() => navigate({ to: "/environments/new" })}>
                <Plus />
                New environment
              </Button>
            }
          >
            Start with a name. Add repositories, a setup script and variables later.
          </Empty>
        ) : (
          <ul className="divide-y">
            {environments.data.map((environment) => {
              const state = buildState(environment.build);
              const build = environment.build;
              const threads = environment.threads === 1 ? "1 thread" : environment.threads + " threads";
              return (
                <li key={environment.id}>
                  <Link
                    to="/environments/$environmentId"
                    params={{ environmentId: environment.id }}
                    className="group flex items-center gap-3 rounded-lg px-4 py-4 outline-none transition-colors duration-100 hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring/60 sm:gap-5"
                  >
                    <Box className="hidden size-5 shrink-0 text-muted-foreground sm:block" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{environment.name}</div>
                      <div className="mt-1 truncate text-xs text-muted-foreground">
                        {environment.repositories.map((repository) => repository.folder).join(", ") || "No repositories"}
                      </div>
                    </div>
                    <div className="grid shrink-0 gap-1 text-right sm:w-36 sm:text-left">
                      <Status tone={state.tone} live={state.live} className="justify-end sm:justify-start">{state.label}</Status>
                      {build && <span className="hidden text-xs text-muted-foreground sm:block" title={exactTime(build.finishedAt ?? build.createdAt)}>
                        Build #{build.number} · {ago(build.finishedAt ?? build.createdAt)}
                      </span>}
                      <span className="text-xs text-muted-foreground sm:hidden">{threads}</span>
                    </div>
                    <div className="hidden w-24 text-right text-[13px] tabular-nums sm:grid sm:gap-1">
                      {threads}
                      <span className="text-xs text-muted-foreground">{environment.awake} awake</span>
                    </div>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground group-hover:text-foreground" />
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}
