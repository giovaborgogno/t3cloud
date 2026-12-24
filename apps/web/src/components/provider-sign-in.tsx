import { providersAuth, providersList, type InputOf, type OutputOf } from "@t3cloud/contract";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, CheckCircle2, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { call, errorMessage } from "../lib/api.ts";
import { providerLabels } from "../lib/draft.ts";
import { Button, buttonVariants } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";
import { Input } from "./ui/input.tsx";
import { ErrorState, Loading } from "./ui/states.tsx";

type Input = InputOf<typeof providersAuth>;
type State = OutputOf<typeof providersAuth>;

const primaryAction = buttonVariants({ variant: "primary", className: "h-11 rounded-lg" });

function CodexChallenge({ code, url }: { code: string; url: string }) {
  const [step, setStep] = useState<"copy" | "copied" | "manual">("copy");
  const next = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    if (step === "copied") next.current?.focus();
  }, [step]);

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code);
      setStep("copied");
    } catch {
      setStep("manual");
    }
  }

  return (
    <>
      <div className="flex min-h-14 items-center justify-center gap-2 rounded-lg border bg-muted/60 px-3">
        <code className="select-all text-lg font-medium tracking-widest wrap-anywhere">{code}</code>
        {step === "copied" && <Check className="size-4 shrink-0 text-success" aria-label="Copied" />}
      </div>
      {step === "manual" && <p role="status">Select and copy the code above, then paste it in ChatGPT.</p>}
      {step === "copy" ? (
        <Button variant="primary" className="h-11 rounded-lg" onClick={copyCode}><Copy /> Copy code</Button>
      ) : (
        <a ref={next} className={primaryAction} href={url} target="_blank" rel="noreferrer">
          Continue to ChatGPT <ArrowUpRight />
        </a>
      )}
    </>
  );
}

export function SignInDialog({ agent, close }: { agent: Input["provider"]; close: () => void }) {
  const query = useQueryClient();
  const [state, setState] = useState<State>();
  const [claudeOpened, setClaudeOpened] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const active = useRef<Input | undefined>(undefined);
  const mounted = useRef(true);
  const name = providerLabels[agent].name;
  const pending = state?.flowId;

  useEffect(() => {
    mounted.current = true;
    const timer = setTimeout(() => void perform("start"), 0);
    return () => {
      clearTimeout(timer);
      mounted.current = false;
      if (active.current) void call(providersAuth, active.current).catch(() => undefined);
    };
  }, []);

  function receive(input: Input, next: State) {
    const cancel = next.flowId ? { provider: input.provider, action: "cancel" as const, flowId: next.flowId } : undefined;
    if (!mounted.current) {
      if (input.action === "start" && cancel) void call(providersAuth, cancel).catch(() => undefined);
      return;
    }
    if (next.phase === "succeeded") void query.invalidateQueries({ queryKey: [providersList.id] });
    active.current = cancel;
    setState(next);
    if (next.phase === "failed") setError(next.message ?? "Sign-in failed.");
  }

  useEffect(() => {
    if (!pending || busy || error) return;
    let current = true;
    const input = { provider: agent, action: "poll" as const, flowId: pending };
    const timer = setTimeout(() => {
      call(providersAuth, input).then(
        (next) => { if (current) receive(input, next); },
        (failure) => { if (current) setError(errorMessage(failure)); },
      );
    }, state?.phase === "waiting" ? 1800 : 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [state, agent, busy, error, pending]);

  async function perform(action: "start" | "complete") {
    if (action === "start") setClaudeOpened(false);
    setError("");
    setBusy(action === "complete" ? "Verifying account" : "Starting sign-in");
    try {
      if (action === "start" && active.current) await call(providersAuth, active.current).catch(() => undefined);
      if (!mounted.current) return;
      const input = {
        provider: agent, action,
        ...(action === "complete" ? { flowId: pending, code: code.trim() } : {}),
      };
      setCode("");
      receive(input, await call(providersAuth, input));
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy("");
    }
  }

  const waiting = state?.phase === "waiting" && !busy && !error;
  const instruction = agent === "codex" ? "Copy this code and paste it in ChatGPT."
    : claudeOpened ? "Paste the one-time code from Claude." : "Sign in to Claude to get a one-time code.";

  return (
    <Dialog
      open
      onOpenChange={(next) => { if (!next) close(); }}
      title={name}
      description={waiting ? instruction : undefined}
    >
      <div className="grid min-w-0 gap-3 text-[13px]" aria-live="polite">
        {busy ? <Loading className="py-4" label={busy} /> : error || state?.phase === "cancelled" ? (
          <>
            <ErrorState error={new Error(error || "Sign-in expired.")} />
            <Button className="h-11 rounded-lg" onClick={() => perform("start")}>Restart sign-in</Button>
          </>
        ) : state?.phase === "succeeded" ? (
          <div className="flex items-center gap-2 font-medium"><CheckCircle2 className="size-4 text-success" />{name} is connected</div>
        ) : state?.phase === "waiting" && state.url ? (
          state.deviceCode ? (
            <CodexChallenge key={state.flowId} code={state.deviceCode} url={state.url} />
          ) : !claudeOpened ? (
            <a className={primaryAction} href={state.url} target="_blank" rel="noreferrer" onClick={() => setClaudeOpened(true)}>
              Continue to Claude <ArrowUpRight />
            </a>
          ) : (
            <form className="grid gap-3" onSubmit={(event) => {
              event.preventDefault();
              if (code.trim()) void perform("complete");
            }}>
              <Input type="password" aria-label="Claude one-time code" placeholder="One-time code"
                autoFocus autoComplete="off" maxLength={4096} className="h-11 rounded-lg"
                value={code} onChange={(event) => setCode(event.target.value)} />
              <Button type="submit" variant="primary" className="h-11 rounded-lg" disabled={!code.trim()}>Verify</Button>
              <a className={buttonVariants({ variant: "ghost", className: "h-10 justify-self-center" })}
                href={state.url} target="_blank" rel="noreferrer">Reopen Claude <ArrowUpRight /></a>
            </form>
          )
        ) : (
          <Loading label={state?.phase === "verifying" ? "Verifying account" : "Getting sign-in link"} />
        )}
      </div>
    </Dialog>
  );
}
