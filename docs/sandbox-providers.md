# Sandbox providers

Every build and every thread runs in a sandbox at a provider you choose. The
[comparison](reference/sandbox-providers.md) lists each one’s sizes and limits.

## Choose one

Choose a provider during setup or in **Settings → Sandbox providers** and enter its API key.
t3cloud checks the key with the provider and stores it encrypted.

You can save a key for several providers. The first one is the default, and **Make default**
in Settings changes it. An environment follows the default unless you choose another provider
in its **Sandbox provider** section, so different environments can run at different providers.

When an environment's provider changes, t3cloud builds it again there. When the default
changes, that happens to every environment that follows it. Existing threads stay where they
started, so keep the old account and key while you need them.

You can replace a key with a newer one of the same account at any time. With a key of another
account at the same provider, older threads can't open until you set a key of their account
again, and the first new thread makes t3cloud build its environment again there. Delete the
threads you don't need before you change accounts, because t3cloud can't remove sandboxes
from an account it has no key for.

When a provider fails to pause or remove a sandbox, t3cloud tries again later, also after a
restart, so a sandbox nobody uses doesn't keep running.

A restart or an update of t3cloud doesn't stop the agents that are working. t3cloud connects to the
running sandboxes again and pauses only the idle ones, or one it can't reach for about 10 minutes.

From the command line:

```sh
bun run t3cloud account sandbox-providers
bun run t3cloud account set-sandbox-key --provider daytona --make-default false
bun run t3cloud account use-sandbox-provider e2b
bun run t3cloud environments update my-app --sandbox-provider daytona
bun run t3cloud environments update my-app --sandbox-provider null
```

Without `--make-default false`, the provider of a new key becomes the default. `null` makes
the environment follow the default again.

## What changes between providers

- **Size.** Your plan at the provider can stop below the largest size in the comparison. If
  an environment asks for a size your account doesn’t have, the build log says which size
  t3cloud used instead. When you move an environment to another provider, its size changes to
  the nearest one offered there.
- **Disk.** Most providers let you choose it. Upstash, Vercel, Styne, Buddy and Boat give one
  disk with each size. Some charge for the disk while a thread sleeps, so check the price before
  you choose a large one.
- **Internet access.** Some providers can’t limit which hosts a sandbox reaches. There
  t3cloud refuses an environment with a host allowlist instead of running it without one.
- **t3os.** Only providers with a t3os template of their own can run it. For now that is Instabox.
- **Sandbox URLs.** With public URLs, only T3 Code’s own sign-in protects a sandbox.
- **Sleep.** Every provider keeps files. Some also keep running processes.
- **Status.** A *tested* provider has passed the [live test](development.md#contributing)
  from build through sleep, wake and deletion. We haven’t verified a full thread on
  *experimental* providers yet.

The first build for each system and size prepares an image in your provider account. Replacing a key
makes t3cloud prepare it again. The previous image stays at the provider until you delete it.

## One key for the whole deployment

With closed sign-up, the server can bring its own account. Set `T3CLOUD_SANDBOX` to the
provider’s ID and set the variables in the [comparison](reference/sandbox-providers.md).
An organization's own key replaces it at the same provider. A key for another provider is there
for environments to choose, or to make the default. With open sign-up each person
supplies a key.

If you change `T3CLOUD_SANDBOX` later, t3cloud builds the environments that follow the default
again at the new provider when it restarts. An environment can choose only the provider in
`T3CLOUD_SANDBOX` or one the organization has a key for. Keep the old provider's variables set while threads still run there.

## Docker

`T3CLOUD_SANDBOX=docker` runs sandboxes as containers on the machine that runs t3cloud, with
no provider account. They are as large as that machine allows. The server needs access to
its Docker socket, which is equivalent to root on that machine. A container isolates less
than a provider’s virtual machine, so only the operator can choose Docker and t3cloud
refuses to start with open sign-up.
