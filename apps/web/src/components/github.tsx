import { githubAuth, githubStatus, repositoriesAvailable, type InputOf } from "@berth/contract";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useOp, useOpMutation } from "../lib/api.ts";
import { startGitHub, shouldOpenGitHubPicker } from "../lib/github.ts";
import { GitHubIcon } from "./github-icon.tsx";
import { Button, buttonVariants } from "./ui/button.tsx";
import { Card, CardHeader } from "./ui/card.tsx";
import { ConfirmDialog } from "./ui/confirm.tsx";
import { Dialog } from "./ui/dialog.tsx";
import { Input } from "./ui/input.tsx";
import { ErrorState, Loading } from "./ui/states.tsx";

export function GitHubButton({ onSelect, dirty = false }: { onSelect?: (name: string) => void; dirty?: boolean }) {
  const status = useOp(githubStatus, {});
  const cache = useQueryClient();
  const account = status.data;
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [organization, setOrganization] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const repos = useOp(repositoriesAvailable, {}, { enabled: open && !!account?.login, retry: false });
  const events = useRef<BroadcastChannel | null>(null);

  useEffect(() => {
    if (shouldOpenGitHubPicker() && onSelect) setOpen(true);
    return () => events.current?.close();
  }, []);

  useEffect(() => {
    if (repos.dataUpdatedAt) void cache.invalidateQueries({ queryKey: [githubStatus.id] });
  }, [cache, repos.dataUpdatedAt]);

  async function begin(input: InputOf<typeof githubAuth>) {
    setPending(true);
    setError(null);
    try {
      events.current?.close();
      const channel = dirty ? new BroadcastChannel(crypto.randomUUID()) : undefined;
      events.current = channel ?? null;
      if (channel) channel.onmessage = () => {
        channel.close();
        void cache.invalidateQueries({ queryKey: [githubStatus.id] });
        void cache.invalidateQueries({ queryKey: [repositoriesAvailable.id] });
        setOpen(true);
      };
      await startGitHub(input, channel);
    } catch (failure) {
      setError(failure);
    } finally {
      setPending(false);
    }
  }

  const matches = repos.data?.filter((repo) => repo.fullName.toLowerCase().includes(filter.trim().toLowerCase()));
  const failure = error || status.error || (open && repos.error);
  return (
    <>
      <Button size="sm" disabled={status.isPending} pending={pending && !open}
        onClick={() => account?.login ? setOpen(true) : begin({ action: account?.app ? "identify" : "register" })}>
        <GitHubIcon />
        {account?.login ? "Add from GitHub"
          : account?.app ? "Authorize GitHub account" : "Connect GitHub"}
      </Button>
      {!onSelect && account && !account.app && account.visibility === "private" && (
        <details className="w-full text-[13px] text-muted-foreground">
          <summary className="cursor-pointer">Advanced</summary>
          <form className="mt-3 flex flex-wrap items-center gap-2" onSubmit={(event) => {
            event.preventDefault();
            void begin({ action: "register", organization: organization.trim() });
          }}>
            <Input className="min-w-36 flex-1" value={organization} onChange={(event) => setOrganization(event.target.value)}
              placeholder="GitHub organization" aria-label="GitHub organization" maxLength={39} />
            <Button size="sm" type="submit" disabled={pending || !organization.trim()}>Register in organization</Button>
          </form>
        </details>
      )}
      {!open && failure ? <ErrorState error={failure} /> : null}
      {onSelect && account?.app && <Dialog open={open} onOpenChange={setOpen} title="Choose a repository"
        description={account.login ? "Threads can access all repositories listed here as @" + account.login + "." : "Sign in once for all repositories you allow on GitHub."}>
        <div className="grid gap-3">
          {failure ? <ErrorState error={failure} onRetry={() => { setError(null); void repos.refetch(); }} /> : null}
          {account.login && repos.isPending ? <Loading label="Loading repositories" /> : null}
          {account.login && !repos.error && repos.data?.length ? <>
            <Input type="search" value={filter} onChange={(event) => setFilter(event.target.value)}
              placeholder="Search repositories" aria-label="Search repositories" />
            <div className="grid max-h-[44vh] overflow-y-auto rounded-lg border">
              {matches?.map((repo) => (
                <button type="button" key={repo.fullName}
                  className="flex min-w-0 items-center gap-2 border-b px-3 py-2.5 text-left text-[13px] last:border-0 enabled:hover:bg-muted"
                  onClick={() => {
                    onSelect(repo.fullName);
                    setFilter("");
                    setOpen(false);
                  }}>
                  <span className="truncate">{repo.fullName}</span>
                  {repo.private && <Lock className="size-3 shrink-0 text-muted-foreground" />}
                </button>
              ))}
              {!matches?.length && <p className="p-3 text-sm text-muted-foreground">No matching repositories.</p>}
            </div>
          </> : null}
          {(!account.login || repos.error) &&
            <Button pending={pending} onClick={() => begin({ action: "identify" })}>Authorize GitHub account</Button>}
          {account.login && repos.isSuccess && (!repos.data.length || account.visibility === "public") &&
            <Button disabled={pending} onClick={() => begin({ action: "install" })}>
              {repos.data?.length ? "Add another GitHub account" : "Install GitHub App"} <ArrowUpRight />
            </Button>}
          {account.manageUrl && <a className="text-center text-[13px] text-muted-foreground hover:text-foreground" href={account.manageUrl} target="_blank" rel="noreferrer">Manage access on GitHub ↗</a>}
        </div>
      </Dialog>}
    </>
  );
}

export function GitHubAccount() {
  const status = useOp(githubStatus, {});
  const [confirm, setConfirm] = useState(false);
  const disconnect = useOpMutation(githubAuth, { invalidates: [githubStatus, repositoriesAvailable] });
  const account = status.data;
  const description = account?.login ? "Connected as @" + account.login
    : account?.visibility === "public" ? "This deployment registers a public GitHub App. Choose accounts and repositories on GitHub."
    : "Open pull requests and check Actions from your threads.";
  return (
    <Card>
      <CardHeader title="GitHub" description={description} />
      <div className="flex flex-wrap items-center gap-2 px-4 py-3">
        {account?.login ? (
          <a className={buttonVariants({ size: "sm" })} href={account.manageUrl ?? "https://github.com/settings/installations"}
            target="_blank" rel="noreferrer">
            <GitHubIcon /> Manage access on GitHub <ArrowUpRight />
          </a>
        ) : <GitHubButton />}
        {account?.app && <Button className="ml-auto" variant="danger-ghost" size="sm" onClick={() => setConfirm(true)}>Disconnect</Button>}
      </div>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Disconnect GitHub?"
        description="Berth will forget this app and stop renewing access. Remove the app in GitHub to end access everywhere. New builds and threads will use any saved manual token."
        confirmLabel="Disconnect"
        onConfirm={() => disconnect.mutateAsync({ action: "disconnect" })}
      />
    </Card>
  );
}
