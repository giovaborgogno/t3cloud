import { createHash } from "node:crypto";
import { T3CloudError } from "@t3cloud/contract";
import type { Handlers } from "../api/handlers.ts";
import { requirePermission, runOperation } from "../api/router.ts";
import type { Approvals } from "../core/approvals.ts";
import type { Fleet } from "../core/fleet.ts";
import { shellQuote } from "../sandbox/shell-quote.ts";
import { describeChange } from "./changes.ts";
import type { ThreadCaller } from "./thread-token.ts";
import { INSTRUCTIONS, toolSet, type AskPerson, type ToolOperation } from "./tools.ts";

const SECRET_FILE = "secret-file:";
const MAX_SECRET_CHARS = 32_768;

const instructionsFor = ({ threadId, environmentId }: ThreadCaller) => `${INSTRUCTIONS}

You are in the thread ${threadId}, made from the environment ${environmentId}. What you install here stays in this thread. When the project is missing something every thread needs (a tool, a service, a variable, a secret, a repository or an allowed host), install it here first, check that it works, then offer to add it to the environment with environments_update.

Tools that change something ask the person in this chat before they run, so call them directly instead of asking first.

A setup script runs once per build as root, with bash, in the folder that holds the repositories, and its files are saved for new threads. Processes it starts are not. Keep it safe to run from a clean machine, and never remove lines you don't understand. A secret variable listed without a value keeps the one it has.

Never ask for a secret in the chat or write one in a tool call. Ask for it with the request_secret tool and delivery "file", then send "${SECRET_FILE}<the path it returned>" as the value.`;

const refused = () => new T3CloudError("forbidden", "The person said no. Don't try again unless they ask for it.");

export function threadTools(handlers: Handlers, fleet: Fleet, approvals: Approvals, caller: ThreadCaller) {
  const { actor, threadId } = caller;

  async function approve(op: ToolOperation, input: Record<string, unknown>, message: string, ask: AskPerson | null) {
    const key = createHash("sha256").update(JSON.stringify([op.id, input, message])).digest("hex");
    const inChat = approvals.takeChatAnswer(threadId, key);
    if (inChat === "yes") return;
    if (inChat === "no") throw refused();
    if (ask) {
      const card = approvals.showCard(threadId, message);
      try {
        const action = await ask(message);
        if (card.answer() === "refuse") throw refused();
        if (card.answer() === "accept" && action === "accept") return;
      } finally {
        card.close();
      }
    }
    approvals.askInChat(threadId, key, message);
    throw new T3CloudError("precondition_failed", `Nothing changed yet: the person has to say yes in this chat. Ask them with the text below, complete and word for word, and the answers Yes and No: with your question tool if you have one, or else in a message that ends your turn. When they say yes, call this tool again with exactly the same input.\n\n${message}`);
  }

  async function secretFrom(value: unknown) {
    if (typeof value !== "string" || !value.startsWith(SECRET_FILE)) return value;
    const path = value.slice(SECRET_FILE.length);
    const { exitCode, stdout } = await (await fleet.workshop(threadId)).run(`head -c ${MAX_SECRET_CHARS + 1} -- ${shellQuote(path)}`);
    const secret = stdout.replace(/\r?\n$/, "");
    if (exitCode !== 0 || !path.startsWith("/") || !secret) throw new T3CloudError("invalid_input", `There is no secret in ${path}. Ask the person for it again.`);
    if (secret.length > MAX_SECRET_CHARS) throw new T3CloudError("invalid_input", "That secret is too long.");
    return secret;
  }

  async function withSecrets(input: Record<string, unknown>) {
    const filled = { ...input };
    for (const field of ["value", "apiKey"]) if (field in input) filled[field] = await secretFrom(input[field]);
    if (Array.isArray(input.variables))
      filled.variables = await Promise.all(input.variables.map(async (variable: { secret: boolean; value?: string }) =>
        variable.secret && variable.value !== undefined ? { ...variable, value: await secretFrom(variable.value) } : variable));
    return filled;
  }

  return toolSet(instructionsFor(caller), (op) => !op.mcp.readOnly, async (op, input, ask) => {
    if (op.mcp.readOnly) return runOperation(handlers, op, actor, input);
    requirePermission(op, actor);
    const message = await describeChange(handlers, actor, op, input);
    await approve(op, input, message, ask);
    if ((await describeChange(handlers, actor, op, input)) !== message)
      throw new T3CloudError("conflict", "This changed while the person was deciding, so nothing was done. Read it again before you retry.");
    return runOperation(handlers, op, actor, await withSecrets(input));
  });
}
