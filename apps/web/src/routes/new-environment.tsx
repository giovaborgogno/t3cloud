import { accountGet, environmentsCreate, environmentsList } from "@t3cloud/contract";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { EnvironmentForm } from "../components/environment-form.tsx";
import { Card, PageHeader } from "../components/ui/card.tsx";
import { useOp, useOpMutation } from "../lib/api.ts";
import { createInput, emptyDraft } from "../lib/draft.ts";

export function NewEnvironmentPage() {
  const navigate = useNavigate();
  const account = useOp(accountGet, {}, { staleTime: 60_000 });
  const [initial] = useState(() => emptyDraft(account.data?.sandboxAccount.limits, account.data?.sandboxAccount.provider));
  const create = useOpMutation(environmentsCreate, {
    invalidates: [environmentsList],
    onSuccess: (environment) => navigate({ to: "/environments/$environmentId", params: { environmentId: environment.id }, ignoreBlocker: true }),
  });
  return (
    <>
      <PageHeader
        title="New environment"
        description="Only a name is required. New environments appear in T3 Code automatically once built."
      />
      <Card>
        <EnvironmentForm
          initial={initial}
          submitLabel="Create and build"
          pending={create.isPending}
          error={create.error}
          onSubmit={(draft) => create.mutate(createInput(draft))}
          onCancel={() => navigate({ to: "/environments" })}
        />
      </Card>
    </>
  );
}
