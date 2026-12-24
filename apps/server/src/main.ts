import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import { readConfig } from "./config.ts";
import { createBerth, serve } from "./server.ts";

const config = readConfig();
const berth = await createBerth(config);
const fiber = serve(berth, config.port);
console.log(`[t3cloud] listening on ${config.publicUrl} (sandboxes: ${config.sandboxProvider})`);

const shutdown = async () => {
  await Effect.runPromise(Fiber.interrupt(fiber));
  await berth.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
