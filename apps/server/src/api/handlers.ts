import type { AnyOperation, InputOf, OutputOf } from "@t3cloud/contract";
import type { Auth } from "../auth/auth.ts";
import type { PhoneNotifications } from "../core/notifications.ts";
import type { Actor, Services } from "../core/services.ts";
import type { UseCases } from "../core/usecases.ts";
import type { AgentSetup } from "../gateway/agent-setup.ts";
import { deleteKey, listKeys } from "./apiKeys.ts";

export type Operations = { [Op in AnyOperation as Op["id"]]: Op };

export type Handlers = {
  [Id in keyof Operations]: (actor: Actor, input: InputOf<Operations[Id]>) => Promise<OutputOf<Operations[Id]>>;
};

export function makeHandlers(svc: Services, auth: Auth, usecases: UseCases, agentSetup: AgentSetup, notifications: PhoneNotifications): Handlers {
  return {
    "account.get": (actor) => usecases.account(actor),
    "account.setSandboxKey": (actor, input) => usecases.setSandboxKey(actor, input),
    "account.sandboxProviders": (actor) => usecases.sandboxProviders(actor),
    "account.useSandboxProvider": (actor, input) => usecases.useSandboxProvider(actor, input),
    "apiKeys.list": (actor) => listKeys(svc, actor),
    "apiKeys.create": async (actor, input) => {
      const created = await auth.api.createApiKey({ body: { name: input.name, userId: actor.userId } });
      return { id: created.id, key: created.key };
    },
    "apiKeys.delete": (actor, input) => deleteKey(svc, actor, input.id),
    "credentials.list": (actor) => usecases.credentialsList(actor),
    "credentials.set": (actor, input) => usecases.credentialsSet(actor, input),
    "credentials.delete": (actor, input) => usecases.credentialsDelete(actor, input),
    "environments.list": (actor) => usecases.environmentsList(actor),
    "environments.get": (actor, input) => usecases.environmentsGet(actor, input),
    "environments.create": (actor, input) => usecases.environmentsCreate(actor, input),
    "environments.update": (actor, input) => usecases.environmentsUpdate(actor, input),
    "environments.delete": (actor, input) => usecases.environmentsDelete(actor, input),
    "environments.setUpWithAgent": (actor, input) => agentSetup.start(actor, input.id),
    "builds.list": (actor, input) => usecases.buildsList(actor, input),
    "builds.get": (actor, input) => usecases.buildsGet(actor, input),
    "builds.logs": (actor, input) => usecases.buildsLogs(actor, input),
    "builds.start": (actor, input) => usecases.buildsStart(actor, input),
    "connections.create": (actor) => usecases.connectionsCreate(actor),
    "connections.list": (actor) => usecases.connectionsList(actor),
    "connections.revoke": (actor, input) => usecases.connectionsRevoke(actor, input),
    "threads.list": (actor, input) => usecases.threadsList(actor, input),
    "threads.get": (actor, input) => usecases.threadsGet(actor, input),
    "threads.sleep": (actor, input) => usecases.threadsSleep(actor, input),
    "threads.wake": (actor, input) => usecases.threadsWake(actor, input),
    "providers.list": (actor) => usecases.providersList(actor),
    "providers.auth": (actor, input) => usecases.providersAuth(actor, input),
    "threads.delete": (actor, input) => usecases.threadsDelete(actor, input),
    "github.status": (actor) => usecases.githubStatus(actor),
    "github.auth": (actor, input) => usecases.githubAuth(actor, input),
    "repositories.available": (actor, input) => usecases.repositoriesAvailable(actor, input),
    "notifications.get": (actor) => notifications.get(actor),
    "notifications.turnOn": (actor, input) => notifications.turnOn(actor, input.email),
    "notifications.turnOff": (actor) => notifications.turnOff(actor),
    "notifications.test": (actor) => notifications.test(actor),
    "usage.get": (actor, input) => usecases.usageGet(actor, input),
    "usage.limits": (actor) => usecases.usageLimits(actor),
    "usage.setLimits": (actor, input) => usecases.usageSetLimits(actor, input),
  };
}
