import { accountGet, environmentsList } from "@t3cloud/contract";
import { useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { RedirectTo } from "../components/redirect.tsx";
import { Box, Boxes, ChartColumn, KeyRound, LogOut, Plus, Settings } from "lucide-react";
import type { ComponentType } from "react";
import { BrandMark } from "../components/brand.tsx";
import { ErrorState, Loading } from "../components/ui/states.tsx";
import { isUnauthenticated, useOp } from "../lib/api.ts";
import { FirstVisit } from "./onboarding.tsx";
import { signOut } from "../lib/auth.ts";

const nav: Array<{ to: "/environments" | "/credentials" | "/usage" | "/settings"; label: string; icon: ComponentType<{ className?: string }> }> = [
  { to: "/environments", label: "Environments", icon: Boxes },
  { to: "/credentials", label: "Credentials", icon: KeyRound },
  { to: "/usage", label: "Usage", icon: ChartColumn },
  { to: "/settings", label: "Settings", icon: Settings },
];

function EnvironmentLinks() {
  const environments = useOp(environmentsList, {});
  return (
    <nav aria-label="Your environments" className="mt-5 grid min-h-0 gap-px overflow-y-auto border-t py-4">
      <Link to="/environments/new" className="mb-1 flex h-8 items-center gap-2 rounded-md px-2 text-[13px] font-medium hover:bg-muted data-[status=active]:bg-subtle">
        <Plus className="size-4" /> New environment
      </Link>
      {environments.data?.map((environment) => (
        <Link key={environment.id} to="/environments/$environmentId" params={{ environmentId: environment.id }}
          className="flex h-8 min-w-0 items-center gap-2 truncate rounded-md px-2 text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground data-[status=active]:bg-subtle data-[status=active]:text-foreground">
          <Box className="size-4 shrink-0" /><span className="truncate">{environment.name}</span>
        </Link>
      ))}
    </nav>
  );
}

export function AppShell() {
  const account = useOp(accountGet, {}, { staleTime: 60_000 });
  const location = useLocation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  if (account.isPending) return <Loading className="h-dvh justify-center" />;
  if (account.isError) {
    if (isUnauthenticated(account.error)) return <RedirectTo href={`/sign-in?redirect=${encodeURIComponent(location.href)}`} />;
    return (
      <div className="mx-auto max-w-md px-6 pt-24">
        <ErrorState error={account.error} onRetry={() => account.refetch()} />
      </div>
    );
  }

  const { user } = account.data;
  const leave = async () => {
    await signOut().catch(() => undefined);
    queryClient.clear();
    await navigate({ to: "/sign-in" });
  };

  if (location.pathname === "/onboarding") {
    return (
      <div className="flex min-h-dvh flex-col">
        <header className="flex items-center justify-between gap-4 p-4 sm:px-8">
          <div className="flex items-center gap-2 font-semibold"><BrandMark /> t3cloud</div>
          <button type="button" onClick={leave} className="flex h-11 min-w-0 items-center gap-2 text-xs text-muted-foreground hover:text-foreground" aria-label="Sign out" title="Sign out">
            <span className="truncate">{user.email}</span>
            <LogOut className="size-4 shrink-0" />
          </button>
        </header>
        <Outlet />
      </div>
    );
  }

  const shell = (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-[220px] shrink-0 flex-col border-r bg-background px-3 py-3 md:flex">
        <Link to="/environments" className="mb-4 flex h-8 items-center gap-2 rounded-md px-2 text-[14px] font-semibold tracking-[-0.01em]">
          <BrandMark />
          t3cloud
        </Link>
        <nav className="grid gap-px">
          {nav.map((item) => (
            <Link
              activeOptions={{ exact: true }}
              key={item.to}
              to={item.to}
              className="group flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground data-[status=active]:bg-subtle data-[status=active]:font-medium data-[status=active]:text-foreground"
            >
              <item.icon className="size-4 opacity-80 group-data-[status=active]:opacity-100" />
              {item.label}
            </Link>
          ))}
        </nav>
        <EnvironmentLinks />
        <div className="mt-auto flex items-center gap-2 rounded-md px-2 py-1.5">
          <div className="flex size-6 shrink-0 items-center justify-center rounded-full bg-subtle text-[11px] font-semibold uppercase">
            {(user.name || user.email).slice(0, 1)}
          </div>
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-[12.5px] font-medium">{user.name || user.email}</div>
            <div className="truncate text-[11.5px] text-muted-foreground">{user.email}</div>
          </div>
          <button
            type="button"
            onClick={leave}
            aria-label="Sign out"
            title="Sign out"
            className="flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <LogOut className="size-[15px]" />
          </button>
        </div>
      </aside>
      <div className="min-w-0 flex-1">
        <div className="flex h-12 items-center gap-0.5 border-b px-2 md:hidden">
          <Link to="/environments" className="mr-1 flex items-center gap-2 font-semibold" aria-label="t3cloud home">
            <BrandMark />
            <span className="hidden min-[460px]:inline">t3cloud</span>
          </Link>
          {nav.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="rounded-md px-2 py-1 text-[13px] text-muted-foreground data-[status=active]:bg-subtle data-[status=active]:text-foreground"
            >
              {item.label}
            </Link>
          ))}
        </div>
        <main className="mx-auto w-full max-w-[960px] px-5 pt-8 pb-16 md:px-10 md:pt-10">
          <Outlet />
        </main>
      </div>
    </div>
  );
  return location.pathname === "/environments" ? <FirstVisit userId={user.id}>{shell}</FirstVisit> : shell;
}
