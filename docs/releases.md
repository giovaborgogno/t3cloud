# Releases and updates

Releases use semantic version tags such as `v0.1.0`. Each
[GitHub Release](https://github.com/giovaborgogno/t3cloud/releases) includes
CLI binaries. The multi-architecture server image is
`ghcr.io/giovaborgogno/t3cloud`.

| Image tag | What you get |
| --- | --- |
| `0.1.0` | That release |
| `0.1` | The latest patch release in the 0.1 series |
| `latest` | The latest release |

## Update a server

Read the [changelog](../CHANGELOG.md) and release notes first. Check for new
settings or migration steps. Back up Postgres and make sure you have the original
`T3CLOUD_MASTER_KEY` stored separately. The server applies pending database
migrations at startup.

For [Docker Compose](self-hosting.md) with the public image, check the tag you
use. If you pinned a version, change it to the release you want. Run these
commands in `deploy/`.

```sh
docker compose pull && docker compose up -d
docker compose ps
```

If you built the [personal image](self-hosting.md#personal-accounts),
rebuild it from the new release with `--target personal` and run
`docker compose up -d` with that image. The public image omits both sign-in CLIs.

On Railway, follow the [Railway update steps](railway.md#update).

T3 Code disconnects briefly. The server reconnects to running sandboxes on startup.
Check `/healthz` at your server’s address, sign in and open a thread. If the
update fails, check the logs before changing versions. Reverting an image
doesn’t undo database migrations.

To update the CLI, [run the installer again](../README.md#install-the-cli) or
download the new Windows executable.

## Make a release

1. Choose the next version. Move the entries under **Unreleased** in the
   [changelog](../CHANGELOG.md) to a dated section such as
   `## [0.1.0] - YYYY-MM-DD`. Leave an empty **Unreleased** section at the top.
2. Check that CI passed on the pull request and merge the changes. Check out
   the commit on `main` you want to release. Run `bun run check` with Postgres running.
3. Tag that commit and push just the tag. Replace the example version in both commands.

   ```sh
   git tag -a v0.1.0 -m "Release v0.1.0"
   git push origin v0.1.0
   ```

4. The tag runs the tests, publishes the image with all three tags and creates
   the GitHub Release with CLI binaries. Check the workflow result, the image
   tags and the downloads. Include any steps operators need in the release notes.

## T3 Code updates

Every night a job checks for a newer T3 Code nightly. When it finds one, it
updates the vendored contracts and `T3_PIN`, runs the tests and opens a pull
request. Review the gateway inventory before merging. New methods and routes
start as `deny`. Follow the [contribution rules](../CONTRIBUTING.md#make-a-change)
before allowing any of them.
