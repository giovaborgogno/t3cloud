import { accountGet } from "@t3cloud/contract";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { Button, buttonVariants } from "../components/ui/button.tsx";
import { ErrorState, Loading } from "../components/ui/states.tsx";
import { decideAgent, describeAgent } from "../lib/agent-connection.ts";
import { isUnauthenticated, useOp } from "../lib/api.ts";
import { AuthLayout } from "./auth-layout.tsx";

export function ConnectAgentPage() {
  const [{ search, href }] = useState(() => ({ search: window.location.search, href: window.location.pathname + window.location.search }));
  const account = useOp(accountGet, {}, { retry: false });
  const agent = useQuery({ queryKey: ["connect-agent", search], queryFn: () => describeAgent(search), retry: false });
  const [pending, setPending] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [answered, setAnswered] = useState(false);

  const decide = async (decision: "approve" | "deny") => {
    setPending(decision);
    setError(null);
    try {
      const { redirectTo } = await decideAgent(search, decision === "approve");
      window.location.assign(redirectTo);
      setAnswered(true);
    } catch (failure) {
      setError(failure);
    } finally {
      setPending(null);
    }
  };

  if (agent.isError) return <AuthLayout title="Connect an agent"><ErrorState error={agent.error} /></AuthLayout>;
  if (agent.isPending || account.isPending) return <AuthLayout title="Connect an agent"><Loading className="justify-center" /></AuthLayout>;
  if (answered)
    return <AuthLayout title="Back to your agent" description="You can close this tab when your agent says it is connected."><span /></AuthLayout>;

  return (
    <AuthLayout title={<span className="wrap-anywhere">Connect {agent.data.name}?</span>} description="Approve only if you just started this from your agent.">
      {account.isError ? (
        isUnauthenticated(account.error) ? (
          <Link to="/sign-in" search={{ redirect: href }} className={buttonVariants({ variant: "primary", className: "h-9 w-full" })}>
            Sign in to continue
          </Link>
        ) : (
          <ErrorState error={account.error} onRetry={() => account.refetch()} />
        )
      ) : (
        <div className="grid gap-3">
          <ul className="grid list-disc gap-1.5 rounded-lg bg-muted py-3 pr-4 pl-8 text-[13px]">
            <li>It acts as <span className="font-medium">{account.data.user.email}</span>.</li>
            <li>It can read, change and delete your environments, threads and credentials. It can't read the values of secrets.</li>
            <li>Access goes to <span className="font-medium wrap-anywhere">{agent.data.destination}</span>.</li>
          </ul>
          <p className="text-[12.5px] text-muted-foreground">To disconnect it, delete its key in Settings.</p>
          {error ? <ErrorState error={error} /> : null}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <Button className="h-9" pending={pending === "deny"} disabled={pending !== null} onClick={() => decide("deny")}>Deny</Button>
            <Button variant="primary" className="h-9" pending={pending === "approve"} disabled={pending !== null} onClick={() => decide("approve")}>Approve</Button>
          </div>
        </div>
      )}
    </AuthLayout>
  );
}
