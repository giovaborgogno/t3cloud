import { environmentsList } from "@berth/contract";
import { Link, useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { ConnectButton } from "../components/connect.tsx";
import { Button } from "../components/ui/button.tsx";
import { Card, PageHeader } from "../components/ui/card.tsx";
import { Empty, ErrorState, Loading } from "../components/ui/states.tsx";
import { Status } from "../components/ui/status.tsx";
import { useOp } from "../lib/api.ts";
import { buildState, isBuilding } from "../lib/build.ts";
import { ago, exactTime } from "../lib/time.ts";

export function EnvironmentsPage() {
  const navigate = useNavigate();
  const environments = useOp(environmentsList, {}, {
    refetchInterval: (query) => (query.state.data?.some((environment) => isBuilding(environment.build)) ? 3_000 : 15_000),
  });

  return (
    <>
      <PageHeader
        title="Environments"
        description="Each environment is a recipe for the sandboxes your T3 Code threads run in."
        action={
          <>
            <ConnectButton />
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
            Create one with a name; add repositories, a setup script and variables when you need them.
          </Empty>
        ) : (
          <table className="w-full table-fixed text-[13px]">
            <thead>
              <tr className="border-b text-left text-[12px] text-muted-foreground">
                <th className="w-[26%] py-2 pr-3 pl-4 font-medium">Name</th>
                <th className="w-[30%] px-3 py-2 font-medium">Repositories</th>
                <th className="w-[26%] px-3 py-2 font-medium">Build</th>
                <th className="px-3 py-2 pr-4 text-right font-medium">Threads (awake)</th>
              </tr>
            </thead>
            <tbody>
              {environments.data.map((environment) => {
                const state = buildState(environment.build);
                return (
                  <tr key={environment.id} className="group relative border-b transition-colors duration-100 last:border-0 hover:bg-muted/60">
                    <td className="truncate py-2.5 pr-3 pl-4 font-medium">
                      <Link
                        to="/environments/$environmentId"
                        params={{ environmentId: environment.id }}
                        className="outline-none after:absolute after:inset-0 focus-visible:after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring/60"
                      >
                        {environment.name}
                      </Link>
                    </td>
                    <td className="truncate px-3 py-2.5 text-muted-foreground">
                      {environment.repositories.length === 0 ? (
                        <span className="text-muted-foreground/70">None</span>
                      ) : (
                        environment.repositories.map((repository) => repository.folder).join(", ")
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="flex items-center gap-2">
                        <Status tone={state.tone} live={state.live}>
                          {state.label}
                        </Status>
                        {environment.build ? (
                          <span className="truncate text-muted-foreground" title={exactTime(environment.build.finishedAt ?? environment.build.createdAt)}>
                            {ago(environment.build.finishedAt ?? environment.build.createdAt)}
                          </span>
                        ) : null}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 pr-4 text-right tabular-nums">
                      {environment.threads}
                      <span className="text-muted-foreground"> ({environment.awake})</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
