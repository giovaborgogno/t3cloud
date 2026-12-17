const intent = new Set([
  "agentFeedback.answerRequest",
  "assets.persistChatAttachments",
  "git.preparePullRequestThread",
  "git.runStackedAction",
  "orchestration.dispatchCommand",
  "orchestration.launchThread",
  "peerLinks.answerRequest",
  "projects.createFromThread",
  "projects.mutate",
  "projects.writeFile",
  "secrets.answerRequest",
  "terminal.attach",
  "terminal.open",
  "terminal.write",
  "threadHandoff.adopt",
  "threadHandoff.start",
  "threads.moveWorkspace",
  "vcs.createRef",
  "vcs.createWorktree",
  "vcs.init",
  "vcs.pull",
  "vcs.removeWorktree",
  "vcs.switchRef",
]);

export function wakesSandbox(tag: string, streams: boolean): boolean {
  return !streams || intent.has(tag);
}
