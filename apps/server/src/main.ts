import * as Fiber from "effect/Fiber";
import * as Effect from "effect/Effect";
import { readConfig } from "./config.ts";
import { createT3Cloud, serve } from "./server.ts";

const config = readConfig();
const t3cloud = await createT3Cloud(config);
const fiber = serve(t3cloud, config.port);
console.log(`[t3cloud] listening on ${config.publicUrl} (sandboxes: ${config.sandboxProvider})`);

const shutdown = async () => {
  await t3cloud.finishLaunches();
  await Effect.runPromise(Fiber.interrupt(fiber));
  await t3cloud.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
