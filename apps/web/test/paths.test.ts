import { expect, test } from "bun:test";
import { isSameOriginPath } from "../src/lib/paths.ts";

test("sign-in only returns to paths on t3cloud itself", () => {
  const origin = "https://t3cloud.example.com";
  for (const path of ["/environments", "/device?user_code=ABCD", "/e/default#logs"]) expect(isSameOriginPath(path, origin)).toBe(true);
  for (const path of ["//evil.example/x", "/\\evil.example", "/\tevil", "https://evil.example", "environments"])
    expect(isSameOriginPath(path, origin)).toBe(false);
});
