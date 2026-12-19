import { and, asc, eq, inArray } from "drizzle-orm";
import * as schema from "@berth/db/schema";
import type { Services } from "./services.ts";
import type { ShellHub } from "./shell.ts";

export const PROJECT_ROOT = "/berth/p";

export interface ProjectRef {
  readonly projectId: string;
  readonly environmentId: string;
  readonly organizationId: string;
  readonly folder: string;
}

export function projectRootPath(projectId: string) {
  return `${PROJECT_ROOT}/${projectId}`;
}

export function projectIdFromPath(path: string) {
  return /^\/berth\/p\/([A-Za-z0-9_-]{1,80})(?:\/|$)/.exec(path)?.[1] ?? null;
}

export function environmentFolders(environmentId: string, repositories: readonly { id: string; folder: string }[]) {
  return repositories.length
    ? repositories.map((repository) => ({ id: repository.id, folder: repository.folder }))
    : [{ id: environmentId, folder: "workspace" }];
}

export async function publishProjects(svc: Services, shells: ShellHub, organizationId: string, environmentId: string) {
  const projects = await projectsOf(svc, organizationId, environmentId);
  shells.publish(organizationId, ...projects.map((project) => ({ kind: "project.updated", project })));
}

export async function projectsOf(svc: Services, organizationId: string, environmentId?: string) {
  const environments = await svc.db
    .select()
    .from(schema.environment)
    .where(
      environmentId
        ? and(eq(schema.environment.organizationId, organizationId), eq(schema.environment.id, environmentId))
        : eq(schema.environment.organizationId, organizationId),
    )
    .orderBy(asc(schema.environment.createdAt));
  if (!environments.length) return [];
  const repositories = await svc.db
    .select()
    .from(schema.environmentRepository)
    .where(
      inArray(
        schema.environmentRepository.environmentId,
        environments.map((environment) => environment.id),
      ),
    )
    .orderBy(asc(schema.environmentRepository.position));
  const projects: Record<string, unknown>[] = [];
  for (const environment of environments) {
    const own = repositories.filter((repository) => repository.environmentId === environment.id);
    const entries = own.length
      ? own.map((repository) => ({
          id: repository.id,
          title: own.length === 1 ? environment.name : `${environment.name} / ${repository.folder}`,
        }))
      : [{ id: environment.id, title: environment.name }];
    for (const entry of entries)
      projects.push({
        id: entry.id,
        title: entry.title,
        workspaceRoot: projectRootPath(entry.id),
        defaultModelSelection: null,
        scripts: [],
        createdAt: environment.createdAt.toISOString(),
        updatedAt: environment.updatedAt.toISOString(),
      });
  }
  return projects;
}

export async function resolveProject(svc: Services, organizationId: string, projectId: string): Promise<ProjectRef | null> {
  const [repository] = await svc.db
    .select({
      id: schema.environmentRepository.id,
      folder: schema.environmentRepository.folder,
      environmentId: schema.environment.id,
      organizationId: schema.environment.organizationId,
    })
    .from(schema.environmentRepository)
    .innerJoin(schema.environment, eq(schema.environment.id, schema.environmentRepository.environmentId))
    .where(and(eq(schema.environmentRepository.id, projectId), eq(schema.environment.organizationId, organizationId)));
  if (repository)
    return {
      projectId,
      environmentId: repository.environmentId,
      organizationId,
      folder: repository.folder,
    };
  const [environment] = await svc.db
    .select({ id: schema.environment.id })
    .from(schema.environment)
    .where(and(eq(schema.environment.id, projectId), eq(schema.environment.organizationId, organizationId)));
  if (!environment) return null;
  const [anyRepository] = await svc.db
    .select({ id: schema.environmentRepository.id })
    .from(schema.environmentRepository)
    .where(eq(schema.environmentRepository.environmentId, projectId))
    .limit(1);
  if (anyRepository) return null;
  return { projectId, environmentId: projectId, organizationId, folder: "workspace" };
}

export const DEFAULT_ENVIRONMENT = "default";

export async function defaultEnvironmentRoot(svc: Services, organizationId: string) {
  const [starter] = await svc.db.select({ id: schema.environment.id }).from(schema.environment)
    .where(and(eq(schema.environment.organizationId, organizationId), eq(schema.environment.isDefault, true)));
  if (!starter) return null;
  const projects = await projectsOf(svc, organizationId, starter.id);
  return projects.length === 1 ? String(projects[0]!.workspaceRoot) : null;
}
