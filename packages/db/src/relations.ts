import { defineRelations } from "drizzle-orm";
import * as schema from "./schema.ts";

export const relations = defineRelations(schema, (r) => ({
  environment: {
    repositories: r.many.environmentRepository({
      from: r.environment.id,
      to: r.environmentRepository.environmentId,
    }),
    variables: r.many.environmentVariable({
      from: r.environment.id,
      to: r.environmentVariable.environmentId,
    }),
  },
  member: {
    organization: r.one.organization({ from: r.member.organizationId, to: r.organization.id }),
    user: r.one.user({ from: r.member.userId, to: r.user.id }),
  },
}));
