import { and, eq } from "drizzle-orm";
import * as Schema from "effect/Schema";
import { T3CloudError, ProviderKinds } from "@t3cloud/contract";
import * as schema from "@t3cloud/db/schema";
import {
  DEFAULT_SERVER_SETTINGS,
  ServerSettings,
  decodeSparseServerSettings,
  encodeSparseServerSettings,
  requiredScopesForServerSettingsPatch,
  type ServerSettingsPatch,
  type SparseServerSettings,
} from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { purpose } from "../vault/vault.ts";
import { keepMcpSecrets, redactMcpSecrets } from "./mcp-servers.ts";
import type { Services } from "./services.ts";

type Owner = { organizationId: string; userId: string };
type Overrides = Record<string, unknown>;

const MAX_SETTINGS_BYTES = 512 * 1024;
const T3CLOUD_SCOPES = new Set(["providers:manage", "access:write"]);

const HOST_KEYS = [
  "cloudSpeechCredentials",
  "sourceControlHosts",
  "observability",
  "deviceHosts",
  "easDeviceHosts",
  "simlockDeviceHosts",
] as const;

const PROVIDER_KEYS = ["providerInstances"] as const;
const MCP_KEYS = ["mcpServers", "setProjectMcpServer", "removeProjectMcpServer"] as const;

const SANDBOX_KEYS = [
  "responseStreamingMode",
  "promptSuggestionsEnabled",
  "backgroundCompactionEnabled",
  "idleCompaction",
  "autoResumeLimitedThreads",
  "enableAgentBrowserAccess",
  "textGenerationModelSelection",
  "fallbackModelSelection",
  "threadTitleInstructions",
  "branchNamingMode",
  "branchNamePrefix",
  "branchNameInstructions",
  "removeAgentCreditsOnMerge",
  "sourceControlWritingStyle",
  "sourceControlWriterModelSelection",
  "pullRequestMergeMethod",
  "defaultProjectScripts",
  "disabledSkills",
  "dismissedMcpSignIns",
] as const satisfies readonly (keyof ServerSettings & keyof ServerSettingsPatch)[];

const encodeSettings = Schema.encodeSync(Schema.toCodecJson(ServerSettings));

function without(value: object, keys: readonly string[]) {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
}

function withoutInOverrides(overrides: Readonly<Record<string, object | null>>, keys: readonly string[]) {
  return Object.fromEntries(Object.entries(overrides).map(([id, entry]) => [id, entry && without(entry, keys)]));
}

export function t3cloudOwned(patch: ServerSettingsPatch) {
  const rest = without(patch, MCP_KEYS) as ServerSettingsPatch;
  const overrides = rest.projectSettingsOverrides && withoutInOverrides(rest.projectSettingsOverrides, MCP_KEYS);
  return requiredScopesForServerSettingsPatch({ ...rest, ...(overrides ? { projectSettingsOverrides: overrides } : {}) } as ServerSettingsPatch)
    .some((scope) => T3CLOUD_SCOPES.has(scope));
}

export function changesMcpServers(patch: ServerSettingsPatch) {
  return MCP_KEYS.some((key) => patch[key] !== undefined) || patch.projectSettingsOverrides !== undefined;
}

export function patchSettings(current: ServerSettings, patch: ServerSettingsPatch): ServerSettings {
  const kept = without(patch, HOST_KEYS) as ServerSettingsPatch;
  return keepMcpSecrets(current, applyServerSettingsPatch(current, {
    ...kept,
    ...(kept.projectSettingsOverrides ? { projectSettingsOverrides: withoutInOverrides(kept.projectSettingsOverrides, PROVIDER_KEYS) } : {}),
  } as ServerSettingsPatch));
}

export function readSparseSettings(sparse: SparseServerSettings): ServerSettings {
  try {
    return decodeSparseServerSettings(sparse);
  } catch {
    const readable = Object.entries(sparse).filter(([key, value]) => {
      try {
        decodeSparseServerSettings({ [key]: value });
        return true;
      } catch {
        return false;
      }
    });
    return decodeSparseServerSettings(Object.fromEntries(readable));
  }
}

export function sandboxSettings(settings: ServerSettings, projectId: string, enabled: readonly string[]): ServerSettingsPatch {
  const overrides = (settings.projectSettingsOverrides as Record<string, Overrides>)[projectId] ?? {};
  const patch: Record<string, unknown> = {};
  for (const key of SANDBOX_KEYS) {
    const value = key in overrides ? overrides[key] : settings[key];
    if (value === undefined) continue;
    const instanceId = key.endsWith("ModelSelection") && value ? (value as { instanceId: string }).instanceId : null;
    patch[key] = instanceId && !enabled.includes(instanceId) ? DEFAULT_SERVER_SETTINGS[key] : value;
  }
  return patch as ServerSettingsPatch;
}

const ownedBy = (owner: Owner) =>
  and(eq(schema.t3Settings.organizationId, owner.organizationId), eq(schema.t3Settings.userId, owner.userId));

export class T3Settings {
  constructor(private readonly svc: Services) {}

  private async open(owner: Owner, sealed: string | null | undefined) {
    if (!sealed) return DEFAULT_SERVER_SETTINGS;
    const cipher = await this.svc.keys.cipher(owner.organizationId);
    return readSparseSettings(JSON.parse(cipher.open(sealed, purpose.t3Settings(owner))) as SparseServerSettings);
  }

  async read(owner: Owner) {
    const [row] = await this.svc.db.select({ settings: schema.t3Settings.settings }).from(schema.t3Settings).where(ownedBy(owner));
    return this.open(owner, row?.settings);
  }

  async update(owner: Owner, patch: ServerSettingsPatch) {
    const cipher = await this.svc.keys.cipher(owner.organizationId);
    return this.svc.db.transaction(async (tx) => {
      await tx.insert(schema.t3Settings).values(owner).onConflictDoNothing();
      const [row] = await tx.select({ settings: schema.t3Settings.settings }).from(schema.t3Settings).where(ownedBy(owner)).for("update");
      const next = patchSettings(await this.open(owner, row?.settings), patch);
      const plain = JSON.stringify(encodeSparseServerSettings(next));
      if (plain.length > MAX_SETTINGS_BYTES) throw new T3CloudError("invalid_input", "These T3 Code settings are too large to save.");
      await tx.update(schema.t3Settings)
        .set({ settings: cipher.seal(plain, purpose.t3Settings(owner)), updatedAt: new Date() })
        .where(ownedBy(owner));
      return next;
    });
  }

  async forClient(owner: Owner) {
    const [settings, rows] = await Promise.all([
      this.read(owner),
      this.svc.db.select({
        environmentId: schema.environment.id,
        providers: schema.environment.providers,
        repositoryId: schema.environmentRepository.id,
      }).from(schema.environment)
        .leftJoin(schema.environmentRepository, eq(schema.environment.id, schema.environmentRepository.environmentId))
        .where(eq(schema.environment.organizationId, owner.organizationId)),
    ]);
    const enabled = new Set(rows.flatMap((row) => row.providers.enabled));
    const encoded = encodeSettings(redactMcpSecrets(settings)) as Record<string, unknown> & { environmentName: string; projectSettingsOverrides: Record<string, Overrides> };
    return {
      ...encoded,
      providerInstances: Object.fromEntries(ProviderKinds.map((id) => [id, { driver: id, enabled: enabled.has(id) }])),
      projectSettingsOverrides: {
        ...encoded.projectSettingsOverrides,
        ...Object.fromEntries(rows.map((row) => {
          const projectId = row.repositoryId ?? row.environmentId;
          return [projectId, {
            ...encoded.projectSettingsOverrides[projectId],
            providerInstances: Object.fromEntries(ProviderKinds.map((id) => [id, { enabled: row.providers.enabled.includes(id) }])),
          }];
        })),
      },
    };
  }
}
