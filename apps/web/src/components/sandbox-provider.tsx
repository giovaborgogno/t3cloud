import {
  accountGet, accountSandboxProviders, accountSetSandboxKey, environmentsGet, environmentsList, type OutputOf,
} from "@t3cloud/contract";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { useState } from "react";
import { useOpMutation } from "../lib/api.ts";
import { keyInput, largestOf, warningsFor, type Provider } from "../lib/sandbox-provider.ts";
import { Button } from "./ui/button.tsx";
import { Field } from "./ui/field.tsx";
import { Input, Select } from "./ui/input.tsx";
import { ErrorState } from "./ui/states.tsx";

export const accountQueries = [accountGet, accountSandboxProviders, environmentsGet, environmentsList] as const;

export function SandboxProviderForm({ providers, onSaved }: {
  readonly providers: OutputOf<typeof accountSandboxProviders>;
  readonly onSaved?: (provider: Provider) => void;
}) {
  const choices = providers.filter((provider) => provider.credentials.length > 0);
  const [chosen, setChosen] = useState(() => (choices.find((provider) => provider.active) ?? choices[0]!).id);
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const provider = choices.find(({ id }) => id === chosen) ?? choices[0]!;
  const save = useOpMutation(accountSetSandboxKey, {
    invalidates: accountQueries,
    onSuccess: () => {
      setValues({});
      onSaved?.(provider);
    },
  });
  const input = keyInput(provider, values);
  const group = (label: string, tested: boolean) => (
    <optgroup label={label}>
      {choices.filter((choice) => choice.tested === tested).map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </optgroup>
  );
  return (
    <form
      noValidate
      className="grid gap-3 text-left"
      onSubmit={(event) => {
        event.preventDefault();
        if (input && !save.isPending) save.mutate(input);
      }}
    >
      <Field label="Provider" htmlFor="sandbox-provider" hint={largestOf(provider)}>
        <Select
          id="sandbox-provider"
          value={provider.id}
          disabled={save.isPending}
          onChange={(event) => {
            setChosen(event.target.value as Provider["id"]);
            setValues({});
            save.reset();
          }}
        >
          {group("Tested", true)}
          {group("Experimental", false)}
        </Select>
      </Field>
      {provider.credentials.map((field, index) => (
        <div key={`${provider.id}-${field.name}`} className="grid gap-1.5">
          <div className="flex items-center justify-between gap-3 text-[13px]">
            <label htmlFor={`sandbox-${field.name}`} className="font-medium">{field.label}</label>
            {index === 0 && provider.keyUrl ? (
              <a className="inline-flex items-center gap-1 text-info hover:underline" href={provider.keyUrl} target="_blank" rel="noreferrer">
                Get a key <ArrowUpRight className="size-3.5" />
              </a>
            ) : null}
          </div>
          <Input
            id={`sandbox-${field.name}`}
            type={field.name === "apiKey" ? "password" : "text"}
            autoComplete="off"
            spellCheck={false}
            maxLength={field.name === "apiKey" ? 512 : 200}
            value={values[field.name] ?? ""}
            disabled={save.isPending}
            aria-invalid={Boolean(save.error) || undefined}
            className="font-mono"
            onChange={(event) => {
              setValues({ ...values, [field.name]: event.target.value });
              if (save.error) save.reset();
            }}
          />
        </div>
      ))}
      <ul className="grid list-disc gap-1 pl-4 text-xs text-muted-foreground">
        {warningsFor(provider).map((warning) => <li key={warning}>{warning}</li>)}
      </ul>
      {save.error ? <ErrorState error={save.error} /> : null}
      <Button type="submit" variant="primary" pending={save.isPending} disabled={!input}>
        {save.isPending ? "Checking key" : <>{provider.configured ? `Replace ${provider.name} key` : `Connect ${provider.name}`} <ArrowRight /></>}
      </Button>
    </form>
  );
}
