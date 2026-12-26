import { credentialsDelete, credentialsList, repositoriesAvailable, providersAuth, providersList, type InputOf } from "@t3cloud/contract";
import { GitHubAccount } from "../components/github.tsx";
import { SignInDialog } from "../components/provider-sign-in.tsx";
import { providerLabels } from "../lib/draft.ts";
import { agents } from "../lib/onboarding.ts";
import { Plus } from "lucide-react";
import { useState } from "react";
import { Button } from "../components/ui/button.tsx";
import { Card, CardHeader, PageHeader } from "../components/ui/card.tsx";
import { ConfirmDialog } from "../components/ui/confirm.tsx";
import { ErrorState, Loading } from "../components/ui/states.tsx";
import { Status } from "../components/ui/status.tsx";
import { useOp, useOpMutation } from "../lib/api.ts";
import { ago, exactTime } from "../lib/time.ts";
import { CredentialDialog, type Editing } from "../components/credential-dialog.tsx";

function AgentAccounts() {
  const accounts = useOp(providersList, {});
  const [signingIn, setSigningIn] = useState<InputOf<typeof providersAuth>["provider"] | null>(null);
  const [removing, setRemoving] = useState<InputOf<typeof providersAuth>["provider"] | null>(null);
  const disconnect = useOpMutation(providersAuth, { invalidates: [providersList] });
  if (accounts.isPending) return <Loading />;
  if (accounts.isError) return <ErrorState error={accounts.error} onRetry={() => accounts.refetch()} />;
  if (!accounts.data.enabled) return null;
  return (
    <Card>
      <CardHeader title="Personal accounts" description="Connect once for your new T3 Code threads. Each thread still runs in its own sandbox." />
      {agents.map((provider) => {
        const connected = accounts.data.connected.includes(provider);
        return (
          <div key={provider} className="flex flex-wrap items-center gap-3 border-t px-4 py-3 text-[13px]">
            <div className="mr-auto">
              <div className="font-medium">{providerLabels[provider].name}</div>
              <p className="text-xs text-muted-foreground">{provider === "codex" ? "Sign in with ChatGPT. t3cloud encrypts new sessions and renews access for your threads." : "Sign in with Claude. t3cloud encrypts and saves the subscription token."}</p>
            </div>
            {connected && (
              <>
                <Status tone="success">Connected</Status>
                <Button size="sm" variant="danger-ghost" onClick={() => setRemoving(provider)}>Disconnect</Button>
              </>
            )}
            {!connected && <Button size="sm" onClick={() => setSigningIn(provider)}>Connect</Button>}
          </div>
        );
      })}
      {signingIn && <SignInDialog agent={signingIn} close={() => setSigningIn(null)} />}
      <p className="border-t px-4 py-3 text-xs text-muted-foreground">
        Only connect accounts on a private server you control. New threads receive credentials for enabled providers, overriding manual keys. Code in those sandboxes can read them.
      </p>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={removing ? `Disconnect ${providerLabels[removing].name}?` : "Disconnect account?"}
        description="New threads will use manual credentials if available. Existing sandboxes may retain access. Revoke it with the provider to end access everywhere."
        confirmLabel="Disconnect"
        onConfirm={() => disconnect.mutateAsync({ provider: removing!, action: "disconnect" })}
      />
    </Card>
  );
}

export function CredentialsPage() {
  const credentials = useOp(credentialsList, {});
  const [editing, setEditing] = useState<Editing>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const remove = useOpMutation(credentialsDelete, { invalidates: [credentialsList, repositoriesAvailable] });

  return (
    <>
      <PageHeader
        title="Credentials"
        description="Shared secrets apply to all environments. An environment variable with the same name takes precedence."
        action={
          <Button variant="primary" onClick={() => setEditing({ mode: "add", name: "", fixedName: false })}>
            <Plus />
            Add shared secret
          </Button>
        }
      />
      {credentials.isPending ? (
        <Card>
          <Loading />
        </Card>
      ) : credentials.isError ? (
        <ErrorState error={credentials.error} onRetry={() => credentials.refetch()} />
      ) : (
        <div className="grid gap-6">
          <AgentAccounts />
          <GitHubAccount />
          {credentials.data.length > 0 && (
            <Card>
              <CardHeader title="Shared secrets" />
              <ul className="divide-y">
                {credentials.data.map(({ name, updatedAt }) => (
                  <li key={name} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <div className="mr-auto grid min-w-0 gap-0.5">
                      <code className="text-[13px] wrap-anywhere">{name}</code>
                      <span className="text-xs text-muted-foreground" title={exactTime(updatedAt)}>Set {ago(updatedAt)}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button size="sm" onClick={() => setEditing({ mode: "rotate", name, fixedName: true })}>
                        Rotate
                      </Button>
                      <Button size="sm" variant="danger-ghost" onClick={() => setRemoving(name)}>
                        Remove
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </div>
      )}
      {editing ? <CredentialDialog key={`${editing.mode}:${editing.name}`} editing={editing} onClose={() => setEditing(null)} /> : null}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing ?? ""}?`}
        description="New builds and threads will lose access to this secret. Existing sandboxes keep any copies. If t3cloud relays requests for this key, those requests will stop working."
        confirmLabel="Remove"
        onConfirm={() => remove.mutateAsync({ name: removing! })}
      />
    </>
  );
}
