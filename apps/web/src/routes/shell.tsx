import { accountGet } from "@berth/contract";
import { useQueryClient } from "@tanstack/react-query";
import { Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { RedirectTo } from "../components/redirect.tsx";
import { Boxes, KeyRound, LogOut, Settings } from "lucide-react";
import type { ComponentType } from "react";
import { BrandMark } from "../components/brand.tsx";
import { ErrorState, Loading } from "../components/ui/states.tsx";
import { isUnauthenticated, useOp } from "../lib/api.ts";
import { signOut } from "../lib/auth.ts";

const nav: Array<{ to: "/environments" | "/credentials" | "/settings"; label: string; icon: ComponentType<{ className?: string }> }> = [
  { to: "/environments", label: "Environments", icon: Boxes },
  { to: "/credentials", label: "Credentials", icon: KeyRound },
  { to: "/settings", label: "Settings", icon: Settings },
];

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

  return (
    <div className="flex min-h-dvh">
      <aside className="sticky top-0 hidden h-dvh w-[220px] shrink-0 flex-col border-r bg-background px-3 py-3 md:flex">
        <Link to="/environments" className="mb-4 flex h-8 items-center gap-2 rounded-md px-2 text-[14px] font-semibold tracking-[-0.01em]">
          <BrandMark />
          berth
        </Link>
        <nav className="grid gap-px">
          {nav.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="group flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground data-[status=active]:bg-subtle data-[status=active]:font-medium data-[status=active]:text-foreground"
            >
              <item.icon className="size-4 opacity-80 group-data-[status=active]:opacity-100" />
              {item.label}
            </Link>
          ))}
        </nav>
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
        <div className="flex h-12 items-center gap-1 border-b px-3 md:hidden">
          <Link to="/environments" className="mr-2 flex items-center gap-2 font-semibold">
            <BrandMark />
            berth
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
}
