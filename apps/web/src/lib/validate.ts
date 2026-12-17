import * as Schema from "effect/Schema";

export function problem(schema: Schema.Top, value: unknown): string | null {
  try {
    Schema.decodeUnknownSync(schema as Schema.Codec<unknown, unknown>)(value);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message.replace(/\n\s+at /, " at ") : "is not valid";
  }
}
