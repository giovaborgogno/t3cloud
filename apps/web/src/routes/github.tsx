import { githubAuth, githubStatus } from "@t3cloud/contract";
import { useEffect, useRef, useState } from "react";
import { Button } from "../components/ui/button.tsx";
import { Loading, ErrorState } from "../components/ui/states.tsx";
import { call } from "../lib/api.ts";
import { returnFromGitHub, sendToGitHub } from "../lib/github.ts";

async function complete() {
  const params = new URLSearchParams(location.search);
  history.replaceState(history.state, "", "/github");
  if (params.has("error")) throw new Error("GitHub authorization was cancelled.");
  const code = params.get("code");
  const state = params.get("state");
  if (code && state) {
    const output = await call(githubAuth, { action: "complete", code, state });
    if (output.url) return sendToGitHub(window, output);
    return returnFromGitHub();
  }
  if (params.get("setup_action") === "install" || params.get("setup_action") === "update") {
    const status = await call(githubStatus, {});
    if (status.app && !status.login)
      return sendToGitHub(window, await call(githubAuth, { action: "identify" }));
    return returnFromGitHub();
  }
  if (params.get("setup_action") === "request") throw new Error("An organization owner needs to approve your installation.");
  throw new Error("Start a new connection from t3cloud.");
}

export function GitHubPage() {
  const started = useRef(false);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void complete().catch(setError);
  }, []);
  return (
    <main className="mx-auto grid max-w-md gap-4 px-6 pt-[15vh]">
      {error ? <><ErrorState error={error} /><Button onClick={() => returnFromGitHub()}>Return to t3cloud</Button></>
        : <Loading label="Connecting to GitHub" />}
    </main>
  );
}
