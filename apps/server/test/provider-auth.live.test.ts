import { expect, test } from "bun:test";
import * as Ops from "@t3cloud/contract";
import { startHarness, until } from "./harness.ts";

test.skipIf(process.env.T3CLOUD_LIVE_PROVIDER_AUTH !== "1")("real CLIs issue native sign-in challenges and cancel without a login", async () => {
  const harness = await startHarness({ T3CLOUD_PERSONAL_PROVIDERS: "1" });
  try {
    const { client } = await harness.signUp("provider-probe@example.com");
    for (const provider of ["codex", "claudeAgent"] as const) {
      const { flowId } = await client.call(Ops.providersAuth, { provider, action: "start" });
      try {
        const challenge = await until(async () => {
          const state = await client.call(Ops.providersAuth, { provider, action: "poll", flowId });
          return { phase: state.phase, link: Boolean(state.url), deviceCode: Boolean(state.deviceCode) };
        }, (state) => state.phase !== "starting");
        expect(challenge).toEqual({ phase: "waiting", link: true, deviceCode: provider === "codex" });
      } finally {
        expect(await client.call(Ops.providersAuth, { provider, flowId, action: "cancel" })).toEqual({ phase: "cancelled" });
      }
    }
  } finally {
    await harness.close();
  }
}, 180_000);
