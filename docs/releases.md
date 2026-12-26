# Releases and updates

Releases use semantic version tags such as `v0.1.0`. Each
[GitHub Release](https://github.com/giovaborgogno/t3cloud/releases) includes
CLI binaries and their SHA-256 checksums. The server image for amd64 and arm64 is
`ghcr.io/giovaborgogno/t3cloud`.

| Image tag | What you get |
| --- | --- |
| `0.1.0` | That release |
| `0.1` | The latest patch release in the 0.1 series |
| `latest` | The latest release |

## Update a server

Read the [changelog](../CHANGELOG.md) and release notes first. Check for new
settings or migration steps. [Back up Postgres](self-hosting.md#back-up-and-update)
and keep the original `T3CLOUD_MASTER_KEY` separately. The server applies
pending database migrations at startup.

For [Docker Compose](self-hosting.md) with the public image, update `T3CLOUD_IMAGE`
in `deploy/.env` if you pinned a version. Run these commands in `deploy/`.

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

## Verify a CLI download

The release workflow records build provenance for each binary. To verify it with
the [GitHub CLI](https://cli.github.com/manual/gh_attestation_verify), run this
command with the name of the file you downloaded.

```sh
gh attestation verify t3cloud-linux-x64 --repo giovaborgogno/t3cloud
```

## Make a release

1. Choose the next version. Move the entries under **Unreleased** in the
   [changelog](../CHANGELOG.md) to a dated section such as
   `## [0.1.0] - YYYY-MM-DD`. Include any steps operators need. Leave an empty
   **Unreleased** section at the top.

   The release job uses that version’s section as the GitHub Release notes.
   A missing or empty section fails the job after the image tags have been
   published. Preview the notes before tagging. Replace `v0.1.0` with your tag.

   ```sh
   bun scripts/release-notes.ts v0.1.0
   ```

2. Check that CI passed on the pull request and merge the changes. Check out
   the commit on `main` you want to release. Run `bun run check` with Postgres running.
3. Tag that commit and push just the tag. Replace the example version in both commands.

   ```sh
   git tag -a v0.1.0 -m "Release v0.1.0"
   git push origin v0.1.0
   ```

4. Pushing the tag starts CI. Once it passes, the workflow builds the image
   and CLI binaries, publishes the image and creates the GitHub Release.
   Check the image tags, release notes and downloads.

## T3 Code updates

In the repository’s **Settings → Actions → General**, turn on
[**Allow GitHub Actions to create and approve pull requests**](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository).
The nightly workflow needs this permission to open pull requests.

Every night the workflow checks for a newer T3 Code nightly. When it finds one,
it updates the server version, `T3_PIN`, vendored contracts and gateway inventory.
It opens or updates a pull request, then starts CI on that branch. If the new
version breaks a check, you’ll see the failure on the pull request.

To update the same files by hand, run `bun run t3:bump` from the repository
root. Review the diff and run `bun run check` before opening a pull request.
New methods and routes start as `deny`. Follow the
[contribution rules](../CONTRIBUTING.md#make-a-change) before allowing any of them.
