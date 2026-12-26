import { MaxRunning, MonthlyBudget, MonthlyHours, usageGet, usageLimits, usageSetLimits, type SandboxProviderId } from "@t3cloud/contract";
import { useState, type FormEvent, type ReactNode } from "react";
import { Button } from "../components/ui/button.tsx";
import { Card, CardHeader, PageHeader } from "../components/ui/card.tsx";
import { Field } from "../components/ui/field.tsx";
import { Input, Select } from "../components/ui/input.tsx";
import { Empty, ErrorState, Loading } from "../components/ui/states.tsx";
import { Status } from "../components/ui/status.tsx";
import { useOp, useOpMutation } from "../lib/api.ts";
import {
  estimate, hours, numberOrNull, ratedProviders, recentMonths, withoutRate, withRate, type LimitsValue, type UsageValue,
} from "../lib/usage.ts";
import { problem } from "../lib/validate.ts";

const MONTHS_SHOWN = 12;
const usageQueries = [usageGet, usageLimits] as const;

export function UsagePage() {
  const [months] = useState(() => recentMonths(new Date(), MONTHS_SHOWN));
  const [month, setMonth] = useState(months[0]!.value);
  const usage = useOp(usageGet, { month }, { refetchInterval: 60_000 });
  const limits = useOp(usageLimits, {});
  return (
    <>
      <PageHeader
        title="Usage"
        description="Sandbox hours and estimated costs by month."
        action={
          <Select aria-label="Month" className="w-44" value={month} onChange={(event) => setMonth(event.target.value)}>
            {months.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
          </Select>
        }
      />
      <div className="grid gap-6">
        {usage.isPending ? (
          <Card><Loading /></Card>
        ) : usage.isError ? (
          <ErrorState error={usage.error} onRetry={() => usage.refetch()} />
        ) : (
          <Month usage={usage.data} limits={month === months[0]!.value ? limits.data : undefined} />
        )}
        {limits.isPending ? (
          <Card><Loading /></Card>
        ) : limits.isError ? (
          <ErrorState error={limits.error} onRetry={() => limits.refetch()} />
        ) : (
          <>
            <LimitsForm limits={limits.data} />
            <Rates limits={limits.data} />
          </>
        )}
      </div>
    </>
  );
}

function Month({ usage, limits }: { readonly usage: UsageValue; readonly limits: LimitsValue | undefined }) {
  return (
    <>
      <Card>
        <dl className="grid divide-y sm:grid-cols-3 sm:divide-x sm:divide-y-0">
          <Figure label="Estimated cost" value={estimate(usage.estimatedUsd)} limit={limits?.monthlyBudgetUsd != null ? `Budget $${limits.monthlyBudgetUsd}` : null} />
          <Figure label="Sandbox hours" value={hours(usage.hours)} limit={limits?.monthlyHours != null ? `Limit ${limits.monthlyHours} h` : null} />
          <Figure label="Running now" value={String(usage.running)} limit={limits?.maxRunning != null ? `Limit ${limits.maxRunning}` : null} />
        </dl>
        <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">
          Months start at midnight UTC. Estimates use list prices or your rates. They exclude plan fees, credits, free allowances, taxes, network traffic and disk charges during sleep.
          {usage.unpricedHours > 0 ? ` Hours without a rate are excluded from the estimate (${hours(usage.unpricedHours)}).` : null}
        </p>
      </Card>
      <Breakdown title="By environment" rows={usage.environments.map((row) => ({ ...row, label: row.name ?? "Deleted environment" }))} />
      <Breakdown title="By provider" rows={usage.providers.map((row) => ({ ...row, label: row.name }))} />
      <Breakdown title="Your threads by estimated cost" rows={usage.threads.map((row) => ({ ...row, label: row.title ?? "Deleted or untitled thread" }))} />
    </>
  );
}

function Figure({ label, value, limit }: { readonly label: string; readonly value: string; readonly limit: string | null }) {
  return (
    <div className="grid content-start gap-1 px-4 py-4">
      <dt className="text-[13px] text-muted-foreground">{label}</dt>
      <dd className="text-xl font-semibold tabular-nums tracking-[-0.01em]">{value}</dd>
      {limit ? <dd className="text-xs text-muted-foreground">{limit}</dd> : null}
    </div>
  );
}

type Row = Pick<UsageValue, "hours" | "estimatedUsd"> & { readonly id: string; readonly label: string };

function Breakdown({ title, rows }: { readonly title: string; readonly rows: readonly Row[] }) {
  return (
    <Card>
      <CardHeader title={title} />
      {rows.length === 0 ? (
        <Empty title="No usage for this month" />
      ) : (
        <ul className="divide-y">
          {rows.map((row) => (
            <li key={row.id} className="flex items-center gap-3 px-4 py-2.5 text-[13px]">
              <span className="min-w-0 flex-1 truncate font-medium">{row.label}</span>
              <span className="w-20 shrink-0 text-right tabular-nums text-muted-foreground">{hours(row.hours)}</span>
              <span className="w-28 shrink-0 text-right tabular-nums">{estimate(row.estimatedUsd)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function NumberField({ id, label, hint, error, value, onChange, placeholder }: {
  readonly id: string;
  readonly label: string;
  readonly hint?: ReactNode;
  readonly error?: string | null;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly placeholder?: string;
}) {
  return (
    <Field label={label} htmlFor={id} hint={hint} error={error} className="content-start">
      <Input id={id} inputMode="decimal" autoComplete="off" value={value} placeholder={placeholder}
        aria-invalid={Boolean(error) || undefined} onChange={(event) => onChange(event.target.value)} />
    </Field>
  );
}

const LIMIT_FIELDS = [
  { name: "maxRunning", label: "Maximum running sandboxes", schema: MaxRunning, hint: "Includes builds. Idle threads can sleep to make room." },
  { name: "monthlyBudgetUsd", label: "Monthly budget (USD)", schema: MonthlyBudget, hint: "Counts estimated costs only. Hours without a rate don’t count." },
  { name: "monthlyHours", label: "Sandbox hours per month", schema: MonthlyHours, hint: "Counts all hours, even without a rate." },
] as const;

function LimitsForm({ limits }: { readonly limits: LimitsValue }) {
  const [edits, setEdits] = useState<Readonly<Record<string, string>>>({});
  const save = useOpMutation(usageSetLimits, { invalidates: usageQueries, onSuccess: () => setEdits({}) });
  const fields = LIMIT_FIELDS.map((field) => {
    const text = edits[field.name] ?? limits[field.name]?.toString() ?? "";
    return { ...field, text, error: problem(field.schema, numberOrNull(text)) };
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || fields.some(({ error }) => error)) return;
    save.mutate(Object.fromEntries(fields.map(({ name, text }) => [name, numberOrNull(text)])));
  };
  return (
    <Card>
      <CardHeader title="Limits" description="Limits apply when a sandbox starts or wakes. Running agents can exceed monthly limits. Clear a field to remove its limit." />
      <form noValidate onSubmit={submit} className="grid gap-4 px-4 py-4">
        <div className="grid gap-4 sm:grid-cols-3">
          {fields.map(({ name, label, hint, text, error }) => (
            <NumberField key={name} id={`limit-${name}`} label={label} hint={hint} error={error} value={text} placeholder="No limit"
              onChange={(value) => { save.reset(); setEdits({ ...edits, [name]: value }); }} />
          ))}
        </div>
        {save.error ? <ErrorState error={save.error} /> : null}
        <div className="flex items-center gap-3">
          <Button type="submit" variant="primary" pending={save.isPending}>Save limits</Button>
          {save.isSuccess ? <Status tone="success">Saved</Status> : null}
        </div>
      </form>
    </Card>
  );
}

const RATE_FIELDS = [
  { name: "vcpuHour", label: "vCPU" },
  { name: "memoryGbHour", label: "GB of memory" },
  { name: "diskGbHour", label: "GB of disk" },
] as const;

function Rates({ limits }: { readonly limits: LimitsValue }) {
  const [chosen, setChosen] = useState<SandboxProviderId>(ratedProviders[0]!.id);
  const [edits, setEdits] = useState<Readonly<Record<string, string>>>({});
  const save = useOpMutation(usageSetLimits, { invalidates: usageQueries, onSuccess: () => setEdits({}) });
  const provider = ratedProviders.find(({ id }) => id === chosen)!;
  const own = limits.rates.find((rate) => rate.provider === chosen);
  const values = RATE_FIELDS.map((field) => {
    const text = edits[field.name] ?? (own ?? provider.price)?.[field.name].toString() ?? "";
    const value = numberOrNull(text) ?? 0;
    return { ...field, text, value, error: value >= 0 && value <= 1_000 ? null : "must be between 0 and 1,000" };
  });
  const choose = (id: SandboxProviderId) => {
    save.reset();
    setEdits({});
    setChosen(id);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || values.some(({ error }) => error)) return;
    const [vcpuHour, memoryGbHour, diskGbHour] = values.map(({ value }) => value) as [number, number, number];
    save.mutate({ rates: withRate(limits.rates, { provider: chosen, vcpuHour, memoryGbHour, diskGbHour }) });
  };
  return (
    <Card>
      <CardHeader title="Rates" description="Enter hourly rates in USD for each resource. Changes apply to past months too. Blank fields count as zero." />
      <form noValidate onSubmit={submit} className="grid gap-4 px-4 py-4">
        <div className="grid gap-4 sm:grid-cols-4">
          <Field
            label="Provider"
            htmlFor="rate-provider"
            className="content-start"
            hint={
              own ? "Custom rate" : provider.price ? (
                <a className="text-info hover:underline" href={provider.price.source} target="_blank" rel="noreferrer">List price checked {provider.price.checked}</a>
              ) : "No rate available"
            }
          >
            <Select id="rate-provider" value={chosen} disabled={save.isPending} onChange={(event) => choose(event.target.value as SandboxProviderId)}>
              {ratedProviders.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            </Select>
          </Field>
          {values.map(({ name, label, text, error }) => (
            <NumberField key={name} id={`rate-${name}`} label={label} error={error} value={text} placeholder="0"
              onChange={(value) => { save.reset(); setEdits({ ...edits, [name]: value }); }} />
          ))}
        </div>
        {save.error ? <ErrorState error={save.error} /> : null}
        <div className="flex items-center gap-3">
          <Button type="submit" pending={save.isPending}>Save rate</Button>
          {own ? (
            <Button variant="ghost" disabled={save.isPending} onClick={() => save.mutate({ rates: withoutRate(limits.rates, chosen) })}>
              Remove custom rate
            </Button>
          ) : null}
          {save.isSuccess ? <Status tone="success">Saved</Status> : null}
        </div>
      </form>
    </Card>
  );
}
