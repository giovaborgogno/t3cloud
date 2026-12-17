import * as Schema from "effect/Schema";
import * as RpcSchema from "effect/rpc/RpcSchema";
import { WsRpcGroup } from "@t3tools/contracts/rpc";

type Codec = Schema.Codec<unknown, unknown>;

const rpcs = (WsRpcGroup as unknown as { requests: Map<string, { successSchema: Schema.Top }> }).requests;
const codecs = new Map<string, Codec>();

function codec(tag: string): Codec {
  const cached = codecs.get(tag);
  if (cached) return cached;
  const rpc = rpcs.get(tag);
  if (!rpc) throw new Error(`unknown T3 method ${tag}`);
  const schema = RpcSchema.isStreamSchema(rpc.successSchema)
    ? (rpc.successSchema as unknown as { success: Schema.Top }).success
    : rpc.successSchema;
  const made = Schema.toCodecJson(schema) as unknown as Codec;
  codecs.set(tag, made);
  return made;
}

export function fromJson(tag: string, value: unknown): unknown {
  return Schema.decodeUnknownSync(codec(tag))(value);
}

export function toJson(tag: string, value: unknown): unknown {
  return Schema.encodeUnknownSync(codec(tag))(value);
}
