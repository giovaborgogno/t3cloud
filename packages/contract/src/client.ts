import * as Schema from "effect/Schema";
import { T3CloudError, errorText, isErrorCode } from "./errors.ts";
import { fillPath, jsonCodec, pathParams, type InputOf, type Operation, type OutputOf } from "./operation.ts";

export interface ClientOptions {
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly bearer?: string;
  readonly organizationId?: string;
  readonly fetch?: typeof fetch;
  readonly credentials?: RequestCredentials;
}

export class T3CloudClient {
  constructor(private readonly options: ClientOptions) {}

  async call<Op extends Operation>(op: Op, input: InputOf<Op>): Promise<OutputOf<Op>> {
    let encoded: Record<string, unknown>;
    try {
      encoded = Schema.encodeUnknownSync(jsonCodec(op.input))(input) as Record<string, unknown>;
    } catch (error) {
      throw new T3CloudError("invalid_input", errorText(error));
    }
    const params = new Set(pathParams(op.path));
    const url = new URL(`/t3cloud/v1${fillPath(op.path, encoded)}`, this.options.baseUrl);
    const rest: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(encoded)) if (!params.has(key)) rest[key] = value;
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.options.apiKey) headers["x-api-key"] = this.options.apiKey;
    if (this.options.bearer) headers.authorization = `Bearer ${this.options.bearer}`;
    if (this.options.organizationId) headers["x-organization-id"] = this.options.organizationId;
    let body: string | undefined;
    if (op.method === "GET" || op.method === "DELETE") {
      for (const [key, value] of Object.entries(rest))
        if (value !== undefined) url.searchParams.set(key, typeof value === "string" ? value : JSON.stringify(value));
    } else {
      headers["content-type"] = "application/json";
      body = JSON.stringify(rest);
    }
    const response = await (this.options.fetch ?? fetch)(url, {
      method: op.method,
      headers,
      body,
      credentials: this.options.credentials,
    });
    const text = await response.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      if (response.ok) throw new T3CloudError("internal", "The server sent a response that is not JSON.");
    }
    if (!response.ok) {
      const error = (json as { error?: { code?: string; message?: string } } | null)?.error;
      const code = error?.code && isErrorCode(error.code) ? error.code : "internal";
      throw new T3CloudError(code, error?.message ?? `HTTP ${response.status}`);
    }
    return Schema.decodeUnknownSync(jsonCodec(op.output))(json) as OutputOf<Op>;
  }
}
