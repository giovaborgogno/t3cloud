import { expect, test } from "bun:test";
import { keptAlive } from "../src/gateway/link/kept-alive.ts";

test("a long answer keeps its connection busy and is still one JSON value", async () => {
  const { promise, resolve } = Promise.withResolvers<string>();
  const reader = keptAlive(promise, 5).getReader();
  const first = new TextDecoder().decode((await reader.read()).value);
  expect(first).toBe(" ");
  resolve('{"done":true}');
  let rest = "";
  for (let part = await reader.read(); !part.done; part = await reader.read()) rest += new TextDecoder().decode(part.value);
  expect(JSON.parse(first + rest)).toEqual({ done: true });
});

test("a caller that hangs up is not written to again", async () => {
  const { promise, resolve } = Promise.withResolvers<string>();
  const stream = keptAlive(promise, 5);
  await stream.cancel();
  resolve("{}");
  await Bun.sleep(20);
  expect((await stream.getReader().read()).done).toBe(true);
});
