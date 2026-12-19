import * as Schema from "effect/Schema";

export type HttpMethod = "GET" | "POST" | "PATCH" | "DELETE";

export type Permission = "organization:read" | "organization:write" | "organization:admin";

export interface McpHints {
  readonly readOnly?: boolean;
  readonly destructive?: boolean;
  readonly idempotent?: boolean;
}

export interface Operation<I extends Schema.Top = Schema.Top, O extends Schema.Top = Schema.Top> {
  readonly id: string;
  readonly summary: string;
  readonly description: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly input: I;
  readonly output: O;
  readonly permission: Permission;
  readonly cli: { readonly args?: readonly string[] };
  readonly mcp: McpHints | false;
}

export type InputOf<Op> = Op extends Operation<infer I, Schema.Top> ? I["Type"] : never;
export type OutputOf<Op> = Op extends Operation<Schema.Top, infer O> ? O["Type"] : never;

export function operation<Id extends string, I extends Schema.Top, O extends Schema.Top>(op: Operation<I, O> & { readonly id: Id }) {
  return op;
}

export function pathParams(path: string) {
  return [...path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!);
}

export function fillPath(path: string, input: Record<string, unknown>) {
  return path.replace(/\{(\w+)\}/g, (_, key: string) => encodeURIComponent(String(input[key])));
}

export function jsonCodec(schema: Schema.Top) {
  return Schema.toCodecJson(schema) as unknown as Schema.Codec<unknown, unknown>;
}
