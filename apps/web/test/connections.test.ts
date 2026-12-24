import { expect, test } from "bun:test";
import { hasPairedApp } from "../src/lib/connections.ts";

const connection = (kind: "app" | "machine") => ({
  id: crypto.randomUUID(),
  kind,
  clientLabel: null,
  clientDeviceType: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: null,
  expiresAt: "2026-02-01T00:00:00.000Z",
});

test("a linked machine does not count as a paired app", () => {
  expect(hasPairedApp([])).toBe(false);
  expect(hasPairedApp([connection("machine")])).toBe(false);
  expect(hasPairedApp([connection("machine"), connection("app")])).toBe(true);
});
