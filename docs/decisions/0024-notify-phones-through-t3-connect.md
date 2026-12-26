# 24. Notify phones through T3 Connect

Accepted.

## Context

T3 Code tells a phone that a thread finished, failed or needs the person through T3 Connect, its
relay. The T3 server that would send that lives in a sandbox here, without a link to the relay, so
someone with the laptop closed heard nothing.

T3's contract has a way in for a machine without an account token: it asks to join an account, and
the person approves it in T3 Code after comparing a code. The request can leave managed tunnels out,
which makes a link that only publishes.

## Decision

t3cloud sends notices through T3 Connect with that request and `managedTunnelsEnabled: false`. The
other option was Web Push from t3cloud's own page. It would need a second app on the phone, on iOS
added to the Home Screen, and a tap would not open the thread in T3 Code.

- Each person turns it on, in their own settings, with the email of their T3 account. Nothing contacts
  the relay before. t3cloud keeps no account token and does not keep the email, only a masked one.
- Each person has a signing key of their own. The relay stores and delivers by environment and key, so
  people of one deployment share the environment id the T3 Code apps know and still get only their own
  notices. The key and the publishing credential are sealed with the organization's key.
- The link gives the relay no way in. `/api/connect/*` stays denied, the reported endpoint is a
  loopback address, and the relay refuses to connect to endpoints it does not manage.
- A notice has the thread's id, title, state and model, the environment's name and a time. T3's contract
  requires all of them. It never has message text. A title can say what the person asked for.
- The state comes from the shell updates the server already receives, with T3's rules for when a
  thread has news. Stopped, quiet, settled, snoozed and delegated runs send nothing.
- Every notice has a key: the run that ended or the question that waits. t3cloud stores the key before
  it sends. The proof's id comes from that key, and the relay takes each id once, so a retry or a
  restart does not notify twice. Unsent notices are stored sealed and go out after a restart.
- An end waits five seconds, as in T3, so a queued message does not make it false.

These operations are not in the MCP server. An agent could otherwise send thread titles to someone else's account.

## Consequences

- It depends on T3 Connect, a service of T3's that can change or stop. A T3 upgrade must check it.
- The relay allows 120 notices a minute per environment id, so everyone on a deployment shares that. Past it
  t3cloud waits as long as the relay says.
- The relay does not ring for an end older than two minutes, so an outage longer than that loses its sound.
- Only waiting, finished and failed states are sent. A Live Activity does not show threads that are working.
- A subagent's own question is not sent, because t3cloud follows only the thread itself.
- Turning it off deletes the credential but keeps the key, because the relay ties the account to it until
  the person removes t3cloud there. For the same reason two people, or one person in two
  organizations, cannot use the same T3 account from one deployment.
- A new `T3CLOUD_URL` makes a new environment id, and everyone turns notifications on again.
