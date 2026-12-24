"use client";

import { useState, type SubmitEvent } from "react";

type AccessState = "idle" | "pending" | "joined" | "error";

export function AccessForm({ endpoint }: { endpoint?: string }) {
  const [state, setState] = useState<AccessState>("idle");

  async function request(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!endpoint || state === "pending") return;
    setState("pending");
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { Accept: "application/json" },
        body: new FormData(event.currentTarget),
        signal: AbortSignal.timeout(12000),
      });
      setState(response.ok ? "joined" : "error");
    } catch {
      setState("error");
    }
  }

  return (
    <form action={endpoint} method="post" onSubmit={request} className={state} aria-label="Request access to t3cloud">
      {state !== "joined" && (
        <div className="signup">
          <input name="email" type="email" aria-label="Email address" placeholder="you@example.com" required autoComplete="email" maxLength={254} />
          <button type="submit" disabled={!endpoint || state === "pending"} aria-busy={state === "pending"}>
            {state === "pending" ? "Requesting…" : "Request access"}
            <svg width="17" height="17" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 10h14m-6-6 6 6-6 6" />
            </svg>
          </button>
        </div>
      )}
      <div role="status">
        {state === "joined" && "You’re on the list. Thanks for joining!"}
        {state === "error" && "Couldn’t save your email. Please try again."}
      </div>
    </form>
  );
}
