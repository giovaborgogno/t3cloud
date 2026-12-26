import type { Operation } from "@t3cloud/contract";
import { inputSchemaOf } from "@t3cloud/contract";

export interface Parsed {
  readonly positionals: string[];
  readonly flags: Record<string, string | true>;
}

const SWITCHES = new Set(["json", "help", "follow", "version"]);

export function parseArgs(argv: readonly string[]): Parsed {
  const positionals: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (arg === "--") {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const [name, inline] = arg.slice(2).split(/=(.*)/s, 2) as [string, string | undefined];
      if (inline !== undefined) flags[name] = inline;
      else if (!SWITCHES.has(name) && argv[index + 1] !== undefined && !argv[index + 1]!.startsWith("--")) flags[name] = argv[++index]!;
      else flags[name] = true;
    } else positionals.push(arg);
  }
  return { positionals, flags };
}

const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

export function commandOf(op: Operation) {
  const [group, action] = op.id.split(".") as [string, string];
  return [kebab(group), kebab(action)] as const;
}

type Property = { type?: string | string[]; anyOf?: Property[] };

function kindOf(property: Property | undefined): string {
  if (!property) return "string";
  if (property.anyOf) return property.anyOf.map(kindOf).find((kind) => kind !== "null") ?? "string";
  return Array.isArray(property.type) ? (property.type.find((type) => type !== "null") ?? "string") : (property.type ?? "string");
}

const isNullable = (property: Property | undefined): boolean =>
  property?.anyOf?.some(isNullable) ?? (Array.isArray(property?.type) ? property.type.includes("null") : property?.type === "null");

export function inputFrom(op: Operation, parsed: Parsed, stdinJson: Record<string, unknown> | null) {
  const schema = inputSchemaOf(op.input) as { properties?: Record<string, Property> };
  const properties = schema.properties ?? {};
  const input: Record<string, unknown> = { ...(stdinJson ?? {}) };
  const args = op.cli.args ?? [];
  if (parsed.positionals.length > args.length)
    throw new Error(`too many arguments; expected ${args.map((arg) => `<${arg}>`).join(" ") || "none"}`);
  args.forEach((name, index) => {
    const value = parsed.positionals[index];
    if (value !== undefined) input[name] = coerce(kindOf(properties[name]), value, name);
  });
  for (const [flag, value] of Object.entries(parsed.flags)) {
    if (["json", "org", "url", "input", "help", "follow"].includes(flag)) continue;
    const name = flag.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
    if (!(name in properties)) throw new Error(`unknown option --${flag}`);
    input[name] = value === true ? true : value === "null" && isNullable(properties[name]) ? null : coerce(kindOf(properties[name]), value, name);
  }
  return input;
}

function coerce(kind: string, value: string, name: string): unknown {
  if (kind === "string") return value;
  if (kind === "integer" || kind === "number") {
    const number = Number(value);
    if (!Number.isFinite(number)) throw new Error(`--${name} must be a number`);
    return number;
  }
  if (kind === "boolean") return value === "true" || value === "1" || value === "yes";
  try {
    return JSON.parse(value);
  } catch {
    throw new Error(`--${name} takes JSON, for example --${name} '[...]'`);
  }
}

export function usageOf(op: Operation) {
  const [group, action] = commandOf(op);
  const schema = inputSchemaOf(op.input) as { properties?: Record<string, Property>; required?: string[] };
  const args = op.cli.args ?? [];
  const required = new Set(schema.required ?? []);
  const options = Object.keys(schema.properties ?? {})
    .filter((name) => !args.includes(name))
    .map((name) => {
      const flag = `--${kebab(name)} <${kindOf(schema.properties![name])}>`;
      return required.has(name) ? flag : `[${flag}]`;
    });
  return [`t3cloud ${group} ${action}`, ...args.map((arg) => (required.has(arg) ? `<${arg}>` : `[${arg}]`)), ...options].join(" ");
}

export const printable = (text: string) => Bun.stripANSI(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
