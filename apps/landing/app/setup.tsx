import "./setup.css";

function Progress() {
  return (
    <svg viewBox="0 0 300 76" className="setup-progress" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M22 28h42v27H22Zm-7 27h56l-4 6H19Z" strokeWidth="2" fill="white" />
      <path d="M86 47h126" strokeWidth="1.6" strokeDasharray="1 7" opacity=".5" />
      <path d="M233 62a13 13 0 0 1-2-26 19 19 0 0 1 36-2 14 14 0 0 1 7 28Z" strokeWidth="2" fill="white" />
      <path d="m241 41 6 6-6 6m10 0h9" strokeWidth="2.4" className="setup-prompt" />
      <rect x="-5" y="42" width="10" height="10" rx="2.5" fill="currentColor" stroke="none" className="setup-packet" />
    </svg>
  );
}

function GitHubIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8" />
    </svg>
  );
}

export function Setup() {
  return (
    <div className="setup">
      <Progress />
      <div className="setup-panel choose">
        <strong>Choose your first agent</strong>
        <small>Sign in once for all your new T3 Code threads.</small>
        <div className="agent-row"><i className="codex" /><div>Codex<small>Sign in with ChatGPT</small></div><span>›</span></div>
        <div className="agent-row"><i className="claude" /><div>Claude Code<small>Sign in with Claude</small></div><span>›</span></div>
      </div>
      <div className="setup-panel github">
        <strong>Connect GitHub</strong>
        <small>Clone repos, open pull requests and check Actions from your threads.</small>
        <div className="setup-action"><GitHubIcon />Connect GitHub <span>↗</span></div>
        <div className="skip">Skip for now</div>
      </div>
      <div className="setup-panel pairing">
        <strong>Connect T3 Code</strong>
        <small>Pair once per device to access all your environments.</small>
        <div className="setup-action">
          <svg viewBox="0 0 24 24" stroke="currentColor" fill="none" strokeWidth="2" strokeLinecap="round">
            <rect x="2" y="3" width="20" height="14" rx="2" /><path d="M12 17v4m-4 0h8" />
          </svg>
          Open T3 Code Desktop
        </div>
        <div className="skip">Open T3 Code in browser</div>
      </div>
      <div className="setup-panel paired">
        <strong>You’re all set</strong>
        <small>Start a Codex thread in T3 Code.</small>
        <div className="connections">
          <div><i className="codex" />Codex<small>Connected</small></div>
          <div><GitHubIcon />GitHub<small>Connected</small></div>
          <div>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M10 13a5 5 0 0 0 7 .5l4-4a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7-.5l-4 4a5 5 0 0 0 7 7l2-2" />
            </svg>
            T3 Code<small>Paired</small>
          </div>
        </div>
      </div>
      <svg className="setup-pointer" viewBox="0 0 24 27" fill="currentColor" stroke="white" strokeWidth="1.7" strokeLinejoin="round">
        <path d="M2 2 5 23l5-5 4 8 5-3-5-8 8-1Z" />
      </svg>
    </div>
  );
}
