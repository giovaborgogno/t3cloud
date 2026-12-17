# Data model

Postgres, Drizzle. Every row that belongs to a tenant carries `organization_id`, and every
query goes through a repository function that takes the organization from the caller's
context, never from the request body. Better Auth owns its own tables (users, sessions,
accounts, organizations, members, invitations, API keys, OAuth clients and tokens, device
codes); berth's tables reference them.

## Tables

```
organization (Better Auth) ─┬─ member (Better Auth) ── user (Better Auth)
                            ├─ organization_key        one data key, wrapped by the master key
                            ├─ sandbox_account         provider, encrypted API key, limits
                            ├─ credential              shared (owner null) or personal
                            └─ environment ─┬─ environment_repository   0..n
                                            ├─ environment_secret
                                            ├─ build ── build_log (chunks, kept for a while)
                                            ├─ connection               member × environment × T3 client
                                            └─ thread ── sandbox
audit_event   organization, actor, action, target, time
```

| Table                    | Columns that matter                                                                                                                                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `organization_key`       | `organization_id`, `wrapped_key`, `created_at`, `rotated_at`                                                                                                                                                                             |
| `sandbox_account`        | `organization_id`, `provider` (`e2b`), `api_key` (encrypted), `template_ref`, `limits` (max sandboxes, idle time)                                                                                                                        |
| `credential`             | `organization_id`, `owner_user_id` (null = shared), `name` (`CLAUDE_CODE_OAUTH_TOKEN`…), `value` (encrypted), `delivery` (`inside` / `outbound`), `rules` (host, header, format)                                                         |
| `environment`            | `organization_id`, `slug` (hostname part), `name`, `setup_script`, `variables`, `network` (`full` or a host list), `providers` (settings), `idle_ms`, `created_by`                                                                       |
| `environment_repository` | `environment_id`, `position`, `url`, `ref`, `folder`                                                                                                                                                                                     |
| `environment_secret`     | `environment_id`, `name`, `value` (encrypted), `delivery`, `rules`                                                                                                                                                                       |
| `build`                  | `environment_id`, `number`, `status` (`queued` `running` `ready` `failed` `canceled`), `settings` (frozen copy of the recipe, secret names only), `snapshot_ref`, `template_ref`, `t3_version`, `manifest`, `error`, `started_by`, times |
| `connection`             | `environment_id`, `user_id`, `client_label`, `t3_session_id`, `scopes`, `last_seen_at`, `revoked_at`                                                                                                                                     |
| `thread`                   | `environment_id`, `t3_thread_id`, `project_id`, `owner_user_id`, `shell` (T3's thread shell with content fields set to `null`, title encrypted; see below), `build_id`, `created_at`, `last_active_at`, `archived_at`                                                                                          |
| `sandbox`                | `thread_id` or `build_id`, `provider_ref`, `state` (`starting` `awake` `asleep` `deleting` `gone`), `endpoint`, `t3_token` (encrypted), `last_activity_at`                                                                                 |
| `audit_event`            | `organization_id`, `actor` (user, API key or system), `action`, `target`, `data`, `at`                                                                                                                                                   |

## What berth does not store

- **Thread messages and tool output.** They live in the thread's sandbox, inside its T3 server.
  If a sandbox is lost, its thread's history is lost with it. Replaying a thread into a new
  sandbox would need berth to keep the events; that is a later, opt-in feature, not v2.
- **Thread content, except the title.** T3's sidebar needs a thread shell per thread. berth keeps
  its title (encrypted with the organization's key) and metadata, and sets the latest
  visible message, the last error text and the pending runtime request to `null`. See
  [T3 gateway](03-t3-gateway.md#threads).
- **Secret values in plain text,** anywhere: not in the database, not in logs, not in builds'
  frozen settings, not in snapshots.
- **Setup output beyond the build log's retention.** Build logs can contain whatever the
  setup script prints; they are kept for a limited time (open question Q7).

## Invariants

- An environment's `slug` never changes and is unique across the deployment.
- A thread belongs to one environment and one build for its whole life.
- A sandbox has exactly one owner: a thread or a build. A build's sandbox is gone once the
  build ends.
- Deleting an environment deletes its threads, sandboxes, snapshots, connections and secrets.
  The provider-side deletes are retried until they succeed; a cleanup worker compares the
  provider's list with berth's and kills what berth does not know (tagged with berth's
  metadata).
- A credential or secret value can be written and used, never read back through any client.
