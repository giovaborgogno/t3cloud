import { environmentsGet, environmentsSetUpWithAgent, threadsList } from "@t3cloud/contract";
import { Sparkles } from "lucide-react";
import { useOpMutation } from "../lib/api.ts";
import { Button } from "./ui/button.tsx";

export function useAgentSetup(environmentId: string) {
  const start = useOpMutation(environmentsSetUpWithAgent, { invalidates: [threadsList, environmentsGet] });
  return {
    started: start.data !== undefined,
    error: start.error,
    button: (className?: string) => (
      <Button className={className} pending={start.isPending} disabled={start.isPending || start.data !== undefined} onClick={() => start.mutate({ id: environmentId })}>
        {start.isPending ? null : <Sparkles />}
        Set up with your agent
      </Button>
    ),
  };
}

export function AgentSetupNotice({ name }: { readonly name: string }) {
  return (
    <div role="status" className="mb-4 rounded-lg bg-muted px-4 py-3 text-left text-[13px]">
      Your agent is working on it in the T3 Code thread “Set up {name}”. It asks you there before it changes anything here.
    </div>
  );
}
