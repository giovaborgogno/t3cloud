import * as Schema from "effect/Schema";
import { ErrorBody, ErrorCodes } from "./errors.ts";
import { pathParams, type Operation } from "./operation.ts";

type JsonSchema = Record<string, unknown>;

export function jsonSchemaOf(schema: Schema.Top): JsonSchema {
  const standard = Schema.toStandardJSONSchemaV1(Schema.toCodecJson(schema) as never) as unknown as {
    "~standard": { jsonSchema: { input: (options: { target: string }) => JsonSchema } };
  };
  return standard["~standard"].jsonSchema.input({ target: "draft-2020-12" });
}

function withoutFields(schema: JsonSchema, fields: readonly string[]) {
  const properties = { ...((schema.properties as Record<string, unknown>) ?? {}) };
  for (const field of fields) delete properties[field];
  const required = ((schema.required as string[]) ?? []).filter((field) => !fields.includes(field));
  return { ...schema, properties, required };
}

export function inputSchemaOf(schema: Schema.Top): JsonSchema {
  const json = jsonSchemaOf(schema);
  const { $schema, not, ...rest } = json;
  void not;
  if (!("type" in rest)) return { $schema, type: "object", properties: {}, additionalProperties: false };
  return { $schema, ...rest, additionalProperties: false };
}

export function describeOperations(operations: readonly Operation[]) {
  return operations.map((op) => ({
    id: op.id,
    summary: op.summary,
    description: op.description,
    method: op.method,
    path: `/t3cloud/v1${op.path}`,
    permission: op.permission,
    cli: op.cli,
    mcp: op.mcp,
    input: inputSchemaOf(op.input),
    output: jsonSchemaOf(op.output),
  }));
}

export function openApi(operations: readonly Operation[], version: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of operations) {
    const input = inputSchemaOf(op.input);
    const params = pathParams(op.path);
    const properties = (input.properties as Record<string, JsonSchema>) ?? {};
    const required = new Set((input.required as string[]) ?? []);
    const parameters = params.map((name) => ({ name, in: "path", required: true, schema: properties[name] ?? { type: "string" } }));
    const bodyless = op.method === "GET" || op.method === "DELETE";
    if (bodyless)
      for (const [name, schema] of Object.entries(properties))
        if (!params.includes(name)) parameters.push({ name, in: "query", required: required.has(name), schema });
    const errors = Object.fromEntries(
      [...new Set(Object.values(ErrorCodes).map((code) => code.status))].map((status) => [
        String(status),
        { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
      ]),
    );
    const path = `/t3cloud/v1${op.path}`;
    paths[path] ??= {};
    paths[path]![op.method.toLowerCase()] = {
      operationId: op.id,
      summary: op.summary,
      description: op.description,
      "x-t3cloud-permission": op.permission,
      parameters,
      ...(bodyless
        ? {}
        : { requestBody: { required: true, content: { "application/json": { schema: withoutFields(input, params) } } } }),
      responses: { "200": { description: "OK", content: { "application/json": { schema: jsonSchemaOf(op.output) } } }, ...errors },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "t3cloud", version },
    components: {
      securitySchemes: {
        apiKey: { type: "apiKey", in: "header", name: "x-api-key" },
        bearer: { type: "http", scheme: "bearer" },
      },
      schemas: { Error: jsonSchemaOf(ErrorBody) },
    },
    security: [{ apiKey: [] }, { bearer: [] }],
    paths,
  };
}
