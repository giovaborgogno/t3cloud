import { Email, notificationsGet, notificationsTest, notificationsTurnOff, notificationsTurnOn } from "@t3cloud/contract";
import { useState, type FormEvent } from "react";
import { useOp, useOpMutation } from "../lib/api.ts";
import { problem } from "../lib/validate.ts";
import { Button } from "./ui/button.tsx";
import { Card, CardHeader } from "./ui/card.tsx";
import { Field } from "./ui/field.tsx";
import { Input } from "./ui/input.tsx";
import { ErrorState, Loading } from "./ui/states.tsx";
import { Status } from "./ui/status.tsx";

const CHECK_MS = 5_000;

export function PhoneNotifications() {
  const notifications = useOp(notificationsGet, {}, { refetchInterval: ({ state }) => (state.data?.status === "asking" ? CHECK_MS : false) });
  const turnOff = useOpMutation(notificationsTurnOff, { invalidates: [notificationsGet] });
  const test = useOpMutation(notificationsTest);
  const { data } = notifications;
  const failure = turnOff.error ?? test.error;
  return (
    <Card>
      <CardHeader
        title="Phone notifications"
        description="Get a notification in T3 Code when an agent finishes, fails or needs your input."
        action={data?.status === "on" ? <Status tone="success">On</Status> : data?.status === "asking" ? <Status tone="info" live>Waiting for approval</Status> : null}
      />
      {notifications.isPending ? (
        <Loading />
      ) : !data ? (
        <ErrorState className="m-3" error={notifications.error} onRetry={() => notifications.refetch()} />
      ) : (
        <div className="grid max-w-md gap-3 px-4 py-4 text-[13px]">
          {data.problem ? <p role="alert" className="text-danger">{data.problem}</p> : null}
          {data.status === "off" || data.status === "failed" ? <TurnOn /> : null}
          {data.status === "asking" ? (
            <>
              <p>Sign in to T3 Code as {data.sentTo}. Open Settings → T3 Connect. Add this machine only if the codes match.</p>
              <code className="select-all rounded-lg border bg-muted/60 px-3 py-3 text-center text-lg font-medium tracking-widest">{data.code}</code>
            </>
          ) : null}
          {data.status === "on" ? <p>Notifications go to phones signed in as {data.sentTo}.</p> : null}
          {test.data ? (
            <p role="status">
              {test.data.phones > 0 ? "Test notification sent." : "No phone is connected. Open T3 Code on your phone, sign in to T3 Connect and allow notifications."}
            </p>
          ) : null}
          {failure ? <ErrorState error={failure} /> : null}
          {data.status === "on" || data.status === "asking" ? (
            <div className="flex gap-2">
              {data.status === "on" ? <Button size="sm" pending={test.isPending} onClick={() => test.mutate({})}>Send a test</Button> : null}
              <Button size="sm" variant="danger-ghost" pending={turnOff.isPending} onClick={() => turnOff.mutate({}, { onSuccess: () => test.reset() })}>
                {data.status === "on" ? "Turn off" : "Cancel"}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </Card>
  );
}

function TurnOn() {
  const [email, setEmail] = useState("");
  const [attempted, setAttempted] = useState(false);
  const turnOn = useOpMutation(notificationsTurnOn, { invalidates: [notificationsGet] });
  const emailProblem = problem(Email, email.trim());
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    if (!emailProblem) turnOn.mutate({ email: email.trim() });
  };
  return (
    <form onSubmit={submit} noValidate className="grid gap-3">
      <Field
        label="T3 account email"
        htmlFor="notifications-email"
        error={attempted ? emailProblem : null}
        hint="Notifications share the thread title, status, model and environment name with T3 Connect. Message text stays private, but titles can reveal what you asked."
      >
        <Input
          id="notifications-email"
          type="email"
          value={email}
          autoComplete="email"
          aria-invalid={(attempted && Boolean(emailProblem)) || undefined}
          onChange={(event) => setEmail(event.target.value)}
        />
      </Field>
      {turnOn.error ? <ErrorState error={turnOn.error} /> : null}
      <Button type="submit" variant="primary" className="justify-self-start" pending={turnOn.isPending}>Turn on</Button>
    </form>
  );
}
