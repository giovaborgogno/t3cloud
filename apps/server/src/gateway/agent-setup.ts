import { errorText, T3CloudError } from "@t3cloud/contract";
import type { Fleet } from "../core/fleet.ts";
import { projectsOf } from "../core/projects.ts";
import type { Actor, Services } from "../core/services.ts";
import type { UseCases } from "../core/usecases.ts";
import { defaultModel } from "./link/catalog.ts";
import { LinkFailure } from "./link/failure.ts";
import { providerCatalog } from "./providers.ts";
import type { Gateway } from "./rpc.ts";

const promptFor = (id: string) => `Work out how to set up this project's t3cloud environment, so every new thread starts ready to work.

1. Call the t3cloud tool environments_get with the id ${id} to see the current setup.
2. Read the repository's own instructions (README, AGENTS.md, CONTRIBUTING, CI workflows, lockfiles, version files, compose files) to learn what it needs: language versions, package managers, system packages, databases, browsers, variables.
3. Install what is missing here in this sandbox. Check it with the project's own commands: install dependencies, build, and run its tests.
4. Write a setup script that does the same from a clean machine without questions, and call environments_update with it and the plain variables it needs. I'll be asked to approve the change here. If it needs a secret, ask me for it with request_secret.
5. Follow the build with builds_get. If it fails, read builds_logs, fix the script and try again.
6. Finish with a short summary: what you added, which checks passed and what didn't work.

Don't change the repository's files, commit or push.`;

export class AgentSetup {
  constructor(
    private readonly svc: Services,
    private readonly fleet: Fleet,
    private readonly usecases: UseCases,
    private readonly gateway: Gateway,
  ) {}

  async start(actor: Actor, id: string) {
    const environment = await this.usecases.environmentsGet(actor, { id });
    if (!environment.repositories.length) throw new T3CloudError("precondition_failed", "Add a repository first, so the agent has something to set up.");
    if (!environment.readyBuild) throw new T3CloudError("precondition_failed", "Wait for the environment's first build to finish.");
    if (!this.fleet.offersThreadTools())
      throw new T3CloudError("precondition_failed", "Sandboxes can't reach this t3cloud at a localhost address. Set T3CLOUD_URL to a public one.");
    const session = { userId: actor.userId, organizationId: actor.organizationId, connectionId: "agent-setup" };
    const [project] = await projectsOf(this.svc, actor.organizationId, environment.id);
    const threadId = crypto.randomUUID();
    try {
      const payload = {
        commandId: crypto.randomUUID(),
        projectId: project!.id,
        title: `Set up ${environment.name}`,
        modelSelection: defaultModel(await providerCatalog(this.svc, this.fleet, session, environment.id)),
        runtimeMode: "full-access",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: { text: promptFor(environment.id), attachments: [] },
      };
      await this.fleet.launching(this.gateway.begin(session, threadId, payload).then((started) => this.fleet.launchThread(started, threadId, payload)));
    } catch (error) {
      if (error instanceof LinkFailure) throw new T3CloudError("precondition_failed", "Connect an agent first, so there is one to do the setup.");
      throw error instanceof T3CloudError ? error : new T3CloudError("provider_error", errorText(error));
    }
    return { threadId };
  }
}
