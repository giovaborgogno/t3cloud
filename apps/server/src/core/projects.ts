import { and, asc, eq, inArray } from "drizzle-orm";
import * as schema from "@t3cloud/db/schema";
import { repositoryIdentity } from "./repository-identity.ts";
import type { Services } from "./services.ts";
import type { ShellHub } from "./shell.ts";

const PROJECT_ROOT = "/t3cloud/p";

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
  return /^\/t3cloud\/p\/([A-Za-z0-9_-]{1,80})(?:\/|$)/.exec(path)?.[1] ?? null;
}

export function environmentFolders(environmentId: string, repositories: readonly { id: string; folder: string }[]) {
  return repositories.length
    ? repositories.map((repository) => ({ id: repository.id, folder: repository.folder }))
    : [{ id: environmentId, folder: "workspace" }];
}

export async function publishProjects(svc: Services, shells: ShellHub, organizationId: string) {
  const projects = await projectsOf(svc, organizationId);
  shells.publish(organizationId, ...projects.map((project) => ({ kind: "project.updated", project })));
}

export async function projectsOf(svc: Services, organizationId: string, environmentId?: string) {
  const environments = await svc.db
    .select()
    .from(schema.environment)
    .where(eq(schema.environment.organizationId, organizationId))
    .orderBy(asc(schema.environment.createdAt), asc(schema.environment.id));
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
  const grouped = new Set<string>();
  const identityOf = (id: string, title: string, url: string) => {
    const identity = repositoryIdentity(url, projectRootPath(id));
    if (grouped.has(identity.canonicalKey)) return { ...identity, origin: { canonicalKey: `${identity.canonicalKey}#${id}`, displayName: title } };
    grouped.add(identity.canonicalKey);
    return identity;
  };
  const everyProject = environments.map((environment) => {
    const own = repositories.filter((repository) => repository.environmentId === environment.id);
    const project = (id: string, title: string, url?: string) => ({
      id,
      title,
      workspaceRoot: projectRootPath(id),
      ...(url === undefined ? {} : { repositoryIdentity: identityOf(id, title, url) }),
      defaultModelSelection: null,
      scripts: [],
      createdAt: environment.createdAt.toISOString(),
      updatedAt: environment.updatedAt.toISOString(),
    });
    if (!own.length) return [project(environment.id, environment.name)];
    return own.map(({ id, folder, url }) => project(id, own.length === 1 ? environment.name : `${environment.name} / ${folder}`, url));
  });
  return everyProject.filter((_, index) => environmentId === undefined || environments[index]!.id === environmentId).flat();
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

export async function defaultProject(svc: Services, organizationId: string) {
  const [starter] = await svc.db.select({ id: schema.environment.id }).from(schema.environment)
    .where(and(eq(schema.environment.organizationId, organizationId), eq(schema.environment.isDefault, true)));
  if (!starter) return null;
  const projects = await projectsOf(svc, organizationId, starter.id);
  return projects.length === 1 ? projects[0]! : null;
}
