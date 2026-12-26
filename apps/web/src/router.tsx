import type { QueryClient } from "@tanstack/react-query";
import { createRootRouteWithContext, createRoute, createRouter, Outlet, redirect } from "@tanstack/react-router";
import { isSameOriginPath } from "./lib/paths.ts";
import { AppShell } from "./routes/shell.tsx";
import { CredentialsPage } from "./routes/credentials.tsx";
import { GitHubPage } from "./routes/github.tsx";
import { ConnectAgentPage } from "./routes/connect-agent.tsx";
import { DevicePage } from "./routes/device.tsx";
import { EnvironmentPage } from "./routes/environment.tsx";
import { EnvironmentsPage } from "./routes/environments.tsx";
import { NewEnvironmentPage } from "./routes/new-environment.tsx";
import { NotFound } from "./routes/not-found.tsx";
import { OnboardingPage } from "./routes/onboarding.tsx";
import { PairPage } from "./routes/pair.tsx";
import { SettingsPage } from "./routes/settings.tsx";
import { SignInPage } from "./routes/sign-in.tsx";
import { UsagePage } from "./routes/usage.tsx";

const rootRoute = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  component: Outlet,
  notFoundComponent: NotFound,
});

const signInRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/sign-in",
  validateSearch: (search: Record<string, unknown>): { redirect?: string; error?: string } => ({
    redirect: typeof search.redirect === "string" && isSameOriginPath(search.redirect, window.location.origin) ? search.redirect : undefined,
    error: typeof search.error === "string" ? search.error : undefined,
  }),
  component: SignInPage,
});

const deviceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/device",
  component: DevicePage,
});

const connectAgentRoute = createRoute({ getParentRoute: () => rootRoute, path: "/connect-agent", component: ConnectAgentPage });

const githubRoute = createRoute({ getParentRoute: () => rootRoute, path: "/github", component: GitHubPage });

const pairRoute = createRoute({ getParentRoute: () => rootRoute, path: "/pair", component: PairPage });

const appRoute = createRoute({ getParentRoute: () => rootRoute, id: "app", component: AppShell });

const indexRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/environments" });
  },
});

const onboardingRoute = createRoute({ getParentRoute: () => appRoute, path: "/onboarding", component: OnboardingPage });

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

const usageRoute = createRoute({ getParentRoute: () => appRoute, path: "/usage", component: UsagePage });

const settingsRoute = createRoute({ getParentRoute: () => appRoute, path: "/settings", component: SettingsPage });

const routeTree = rootRoute.addChildren([
  signInRoute,
  deviceRoute,
  connectAgentRoute,
  pairRoute,
  githubRoute,
  appRoute.addChildren([indexRoute, onboardingRoute, environmentsRoute, newEnvironmentRoute, environmentRoute, credentialsRoute, usageRoute, settingsRoute]),
]);

export function createAppRouter(queryClient: QueryClient) {
  return createRouter({ routeTree, context: { queryClient }, defaultPreload: "intent", scrollRestoration: true });
}
