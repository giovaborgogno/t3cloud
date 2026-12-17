import { environmentsCreate, environmentsList } from "@berth/contract";
import { Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { EnvironmentForm } from "../components/environment-form.tsx";
import { Card, PageHeader } from "../components/ui/card.tsx";
import { useOpMutation } from "../lib/api.ts";
import { createInput, emptyDraft } from "../lib/draft.ts";

export function NewEnvironmentPage() {
  const navigate = useNavigate();
  const [initial] = useState(emptyDraft);
  const create = useOpMutation(environmentsCreate, {
    invalidates: [environmentsList],
    onSuccess: (environment) => navigate({ to: "/environments/$environmentId", params: { environmentId: environment.id } }),
  });
  return (
    <>
      <PageHeader
        title="New environment"
        description={
          <>
            <Link to="/environments" className="hover:text-foreground">
              Environments
            </Link>{" "}
            / new
          </>
        }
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
