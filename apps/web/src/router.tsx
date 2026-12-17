import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, createRoute, createRouter, Outlet, redirect } from "@tanstack/react-router";
import { AppShell } from "./routes/shell.tsx";
import { CredentialsPage } from "./routes/credentials.tsx";
import { DevicePage } from "./routes/device.tsx";
import { EnvironmentPage } from "./routes/environment.tsx";
import { EnvironmentsPage } from "./routes/environments.tsx";
import { NewEnvironmentPage } from "./routes/new-environment.tsx";
import { NotFound } from "./routes/not-found.tsx";
import { PairPage } from "./routes/pair.tsx";
import { SettingsPage } from "./routes/settings.tsx";
import { SignInPage } from "./routes/sign-in.tsx";

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Outlet,
  notFoundComponent: NotFound,
});

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sign-in",
  validateSearch: (search: Record<string, unknown>): { redirect?: string; error?: string } => ({
    redirect: typeof search.redirect === "string" && search.redirect.startsWith("/") ? search.redirect : undefined,
    error: typeof search.error === "string" ? search.error : undefined,
  }),
  component: SignInPage,
});

const deviceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/device",
  validateSearch: (search: Record<string, unknown>): { user_code?: string } => ({
    user_code: typeof search.user_code === "string" ? search.user_code : undefined,
  }),
  component: DevicePage,
});

const pairRoute = createRoute({ getParentRoute: () => rootRoute, path: "/pair", component: PairPage });

const appRoute = createRoute({ getParentRoute: () => rootRoute, id: "app", component: AppShell });

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/environments" });
  },
});

const environmentsRoute = createRoute({ getParentRoute: () => appRoute, path: "/environments", component: EnvironmentsPage });

const newEnvironmentRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/environments/new",
  component: NewEnvironmentPage,
});

const environmentRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/environments/$environmentId",
  component: EnvironmentPage,
});

const credentialsRoute = createRoute({ getParentRoute: () => appRoute, path: "/credentials", component: CredentialsPage });

const settingsRoute = createRoute({ getParentRoute: () => appRoute, path: "/settings", component: SettingsPage });

const routeTree = rootRoute.addChildren([
  signInRoute,
  deviceRoute,
  pairRoute,
  appRoute.addChildren([indexRoute, environmentsRoute, newEnvironmentRoute, environmentRoute, credentialsRoute, settingsRoute]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({ routeTree, context: { queryClient }, defaultPreload: "intent", scrollRestoration: true });
}
