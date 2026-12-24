import { and, desc, eq } from "drizzle-orm";
import * as schema from "@t3cloud/db/schema";
import type { Config } from "../config.ts";
import type { Services } from "../core/services.ts";
import type { Fleet } from "../core/fleet.ts";
import type { GatewaySession } from "./rpc.ts";

export type CatalogProvider = Record<string, unknown> & {
  instanceId: string;
  auth: { status: string };
  models: readonly unknown[];
};

function clearNotice(provider: Record<string, unknown>) {
  delete provider.message;
  delete provider.unavailableReason;
  delete provider.availability;
}

export function forT3Cloud<Provider extends object>(config: Config, provider: Provider): Provider {
  const shown = { ...provider } as Record<string, unknown> & { auth: { status: string }; installed: boolean; displayName?: string; instanceId: string };
  delete shown.setup;
  delete shown.versionAdvisory;
  if ((shown.usageLimits as { unavailable?: unknown } | undefined)?.unavailable) delete shown.usageLimits;
  if (shown.installed && shown.auth.status === "unauthenticated") {
    shown.status = "warning";
    shown.message = `${shown.displayName ?? shown.instanceId} has no account in t3cloud yet. Connect one at ${config.publicUrl}/credentials.`;
  }
  return shown as Provider;
}

export async function providerCatalog(svc: Services, fleet: Fleet, session: GatewaySession, environmentId?: string) {
  const [builds, accounts] = await Promise.all([
    svc.db.selectDistinctOn([schema.build.environmentId], {
      manifest: schema.build.manifest,
      environmentId: schema.build.environmentId,
      providers: schema.environment.providers,
      createdAt: schema.build.createdAt,
    }).from(schema.build)
      .innerJoin(schema.environment, eq(schema.environment.id, schema.build.environmentId))
      .where(and(eq(schema.build.organizationId, session.organizationId), eq(schema.environment.organizationId, session.organizationId),
        eq(schema.build.status, "ready"), environmentId ? eq(schema.build.environmentId, environmentId) : undefined))
      .orderBy(schema.build.environmentId, desc(schema.build.createdAt), desc(schema.build.number)),
    fleet.providers.catalogs(session),
  ]);
  builds.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const catalog = new Map<string, CatalogProvider>();
  const live = fleet.liveProviders(session);
  for (const build of builds) {
    const manifest = build.manifest as { providers?: CatalogProvider[] } | null;
    for (const entry of manifest?.providers ?? []) {
      const id = entry.instanceId;
      if (!build.providers.enabled.includes(id)) continue;
      const account = accounts.find((a) => a.provider === id);
      const provider = { ...entry };
      if (account && provider.enabled && provider.installed && provider.auth.status === "unauthenticated") {
        if (account.models?.length) provider.models = account.models;
        provider.auth = { status: "authenticated" };
        provider.checkedAt = account.createdAt.toISOString();
        provider.status = provider.models.length ? "ready" : "warning";
        clearNotice(provider);
        if (!provider.models.length) provider.message = "Connected. Open a thread to discover the available models.";
      }
      const runtime = live.find((item) => item.environmentId === build.environmentId &&
        (id !== "codex" || item.codexId === (account?.id ?? null)) &&
        (!account || item.createdAt >= account.createdAt.getTime()) &&
        item.providers.some((p) => p.instanceId === id));
      const checked = runtime?.providers.find((p) => p.instanceId === id);
      if (checked && checked.auth.status !== "unknown") {
        provider.status = checked.status;
        provider.installed = checked.installed;
        provider.version = checked.version;
        provider.checkedAt = checked.checkedAt;
        provider.auth = { status: checked.auth.status };
        if (checked.models.length || checked.status !== "ready") provider.models = checked.models;
        clearNotice(provider);
        if (checked.status === "error") provider.message = "The provider check failed in this thread. Check the account in t3cloud.";
      }
      const previous = catalog.get(id);
      if (!previous || (previous.status !== "ready" && provider.status === "ready") ||
        (checked && provider.status === "ready" && String(provider.checkedAt) > String(previous.checkedAt)))
        catalog.set(id, provider);
    }
  }
  return [...catalog.values()].map((provider) => forT3Cloud(svc.config, provider));
}
