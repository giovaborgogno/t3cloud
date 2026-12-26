# Self-host with Docker Compose

Use `deploy/compose.yml` to run t3cloud and Postgres. With a domain, Caddy
handles HTTPS. The Compose file at the repository root runs only the development
database.

## Prepare the host

Install Git, Bash and Docker with Compose. For access from another device, point a
domain at the host and allow incoming TCP traffic on ports 80 and 443 for
[Caddy](https://caddyserver.com/docs/automatic-https). Keep Postgres private.
Run one t3cloud instance per database.

Have a [sandbox provider](sandbox-providers.md) key and an OpenAI or Anthropic
API key ready. Running t3cloud in Docker still lets you run threads at a cloud
provider. The [Docker sandbox provider](sandbox-providers.md#docker) is a
separate choice that requires access to the host’s Docker socket.

## Start the server

```sh
git clone https://github.com/giovaborgogno/t3cloud.git
cd t3cloud/deploy
bash setup.sh
```

Enter the address you’ll use to open t3cloud and your email. Setup creates
`deploy/.env` with a new database password and `T3CLOUD_MASTER_KEY`. Keep this
file private. Back up the master key separately from the database before you
save credentials. A new key can’t decrypt an existing installation.

Run the following commands in `deploy/`.

```sh
docker compose up -d
docker compose ps
```

Open the address you gave setup. Choose **Create one** and register with the same
email right away. Password registration doesn’t verify the address. Keep
`T3CLOUD_SIGNUP=closed` and review [who can sign in](configuration.md#sign-in)
before adding anyone else.

[Connect T3 Code](../README.md#connect-t3-code) and send a message in the
`default` environment. A cloud sandbox needs to reach your server to use
[t3cloud’s MCP tools](environments.md#let-an-agent-set-it-up). A localhost
address only works on the machine where you started the server.

## Personal accounts

The public server image accepts API keys and omits both sign-in CLIs. We don’t
redistribute Claude Code because of [its license terms](https://code.claude.com/docs/en/legal-and-compliance).

For personal account sign-in on a private server, build the image from source.
From the repository root, run

```sh
docker build --target personal -t t3cloud:personal .
```

Use `t3cloud:personal` as the t3cloud service image and set
`T3CLOUD_PERSONAL_PROVIDERS=1` in that service’s environment. Recreate the
service with `docker compose up -d` from `deploy/`. Read how
[personal accounts](provider-sign-in.md) work before connecting one.

## Back up and update

Back up Postgres before each update. From `deploy/`, run `docker compose config --services`
to find the Postgres service name. Replace `DB_SERVICE`, `DB_USER` and `DB_NAME`
with that service name, the database user and the database name from the Compose
configuration.

```sh
umask 077
docker compose exec -T DB_SERVICE pg_dump -U DB_USER -d DB_NAME -Fc > "$HOME/t3cloud-$(date +%Y%m%d-%H%M%S).dump"
```

Check that [pg_dump](https://www.postgresql.org/docs/current/app-pgdump.html)
succeeded. Store the backup off the host, separately from the original master key.
Test the restore on a separate database. The backup doesn’t include the files
inside your sandboxes. Push work you need to keep to a remote repository.

From `deploy/`, follow the [update steps](releases.md#update-a-server).
If the site doesn’t open, check `docker compose ps` and `docker compose logs --tail=100`.
Check that `T3CLOUD_URL` matches the origin in your browser and that the domain
points to this host. See [server configuration](configuration.md) and the
[security policy](../SECURITY.md) for the other settings.
