import type { CatalogProvider } from "../providers.ts";
import { LinkFailure } from "./failure.ts";
import type { Limits } from "./limits.ts";

interface OptionDescriptor {
  readonly id: string;
  readonly type: "select" | "boolean";
  readonly options?: readonly { readonly id: string; readonly isDefault?: boolean }[];
  readonly currentValue?: string | boolean;
}

interface CatalogModel {
  readonly slug: string;
  readonly name: string;
  readonly isDefault?: boolean;
  readonly capabilities?: { readonly optionDescriptors?: readonly OptionDescriptor[] } | null;
}

const MAX_LISTED_MODELS = 40;

const modelsOf = (provider: CatalogProvider) => provider.models as readonly CatalogModel[];

function constraintsOf(provider: CatalogProvider) {
  const constraints: string[] = [];
  if (provider.installed !== true) constraints.push("Provider executable is not installed.");
  if (provider.status === "error" || provider.status === "disabled") constraints.push(String(provider.message ?? `Provider status is ${provider.status}.`));
  if (provider.auth.status === "unauthenticated") constraints.push("Provider is not authenticated.");
  return constraints;
}

function optionOf({ id, type, options = [], currentValue }: OptionDescriptor) {
  const fallback = currentValue ?? options.find((option) => option.isDefault)?.id;
  return {
    id,
    values: type === "boolean" ? [false, true] : options.map((option) => option.id),
    ...(fallback === undefined ? {} : { default: fallback }),
  };
}

export function capabilities(providers: readonly CatalogProvider[], limits: Limits, search: string) {
  const terms = search.toLowerCase().split(/\s+/).filter(Boolean);
  return {
    parentThreadId: null,
    inheritedProviderInstanceId: null,
    inheritedModel: null,
    ...limits,
    providers: providers.map((provider) => {
      const constraints = constraintsOf(provider);
      const matching = modelsOf(provider).filter(({ slug, name }) => terms.every((term) => `${slug} ${name}`.toLowerCase().includes(term)));
      const listed = matching.slice(0, MAX_LISTED_MODELS);
      const modes = provider.supportedRuntimeModes;
      return {
        providerInstanceId: provider.instanceId,
        driverKind: provider.driver,
        displayName: provider.displayName ?? null,
        models: listed.map(({ slug, name, capabilities: offered }) => {
          const options = offered?.optionDescriptors ?? [];
          return { id: slug, ...(name.toLowerCase() === slug.toLowerCase() ? {} : { label: name }), ...(options.length ? { options: options.map(optionOf) } : {}) };
        }),
        ...(matching.length > listed.length ? { omittedModels: matching.length - listed.length } : {}),
        ...(Array.isArray(modes) && modes.length ? { runtimeModes: modes } : {}),
        canRunChildTask: constraints.length === 0,
        canRunCrossProviderChildTask: constraints.length === 0,
        constraints,
      };
    }),
    features: {
      appOwnedSubagents: false,
      asyncPolling: true,
      cancellation: true,
      batchThreadCreation: false,
      threadManagement: true,
      incrementalThreadRead: true,
      scheduledTasks: false,
      maxBatchThreads: 1,
    },
  };
}

export function defaultModel(providers: readonly CatalogProvider[]) {
  for (const provider of providers) {
    if (constraintsOf(provider).length) continue;
    const model = modelsOf(provider).find((candidate) => candidate.isDefault) ?? modelsOf(provider)[0];
    if (model) return { instanceId: provider.instanceId, model: model.slug };
  }
  throw new LinkFailure("provider_unavailable", "No agent is ready in this environment. Connect one in t3cloud, or pass modelSelection.");
}
