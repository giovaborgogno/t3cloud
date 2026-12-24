import { maritime as provider } from "@opencoredev/sandbox-sdk/maritime";
import type { OpenSdk } from "./bridge.ts";

const LONGEST_LIFE_MS = 24 * 60 * 60_000;

export const maritime: OpenSdk = ({ apiKey }) => {
  const sandboxes = provider({ apiKey: apiKey! });
  return {
    sandboxes,
    sizeOnRestore: true,
    lifetime: { timeoutMs: LONGEST_LIFE_MS },
    async afterCreate(id) {
      await sandboxes.api.request("PATCH", "/sandboxes/{id}", { params: { id }, body: { keepAwake: true } });
    },
    extendLife: (id) =>
      sandboxes.api.request("POST", "/api/sandboxes/ephemeral/{id}", {
        plane: "api", params: { id }, body: { timeLimitMinutes: LONGEST_LIFE_MS / 60_000 },
      }),
  };
};
