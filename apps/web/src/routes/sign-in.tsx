import { GitHubIcon } from "../components/github-icon.tsx";
import { accountGet } from "@berth/contract";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { RedirectTo } from "../components/redirect.tsx";
import { useState, type FormEvent } from "react";
import { Button } from "../components/ui/button.tsx";
import { Field } from "../components/ui/field.tsx";
import { Input } from "../components/ui/input.tsx";
import { ErrorState, Loading } from "../components/ui/states.tsx";
import { errorMessage, opKey, useOp } from "../lib/api.ts";
import { fetchSignInMethods, signInWithEmail, signInWithSocial, signUpWithEmail, type SocialProvider } from "../lib/auth.ts";
import { AuthLayout } from "./auth-layout.tsx";

const socialLabels: Record<SocialProvider, string> = { google: "Continue with Google", github: "Continue with GitHub" };

export function SignInPage() {
  const search = useSearch({ strict: false }) as { redirect?: string; error?: string };
  const returnTo = search.redirect ?? "/environments";
  const methods = useQuery({ queryKey: ["sign-in-methods"], queryFn: fetchSignInMethods, staleTime: Infinity });
  const account = useOp(accountGet, {}, { retry: false });

  if (account.isSuccess) return <RedirectTo href={returnTo} />;

  return (
    <AuthLayout title="Sign in to berth" description="Cloud environments for T3 Code.">
      {methods.isPending || account.isPending ? (
        <Loading className="justify-center" />
      ) : methods.isError ? (
        <ErrorState error={methods.error} onRetry={() => methods.refetch()} />
      ) : (
        <div className="grid gap-4">
          {search.error ? <ErrorState error={new Error(`Sign-in failed: ${search.error.replaceAll("_", " ")}.`)} /> : null}
          {methods.data.google || methods.data.github ? (
            <div className="grid gap-2">
              {(["github", "google"] as const)
                .filter((provider) => methods.data[provider])
                .map((provider) => (
                  <SocialButton key={provider} provider={provider} returnTo={returnTo} />
                ))}
            </div>
          ) : null}
          {methods.data.email && (methods.data.google || methods.data.github) ? (
            <div className="flex items-center gap-3 text-[12px] text-muted-foreground">
              <span className="h-px flex-1 bg-border" />
              or with email (dev login)
              <span className="h-px flex-1 bg-border" />
            </div>
          ) : null}
          {methods.data.email ? <EmailForm returnTo={returnTo} /> : null}
          {!methods.data.email && !methods.data.google && !methods.data.github ? (
            <p className="rounded-lg bg-muted px-3.5 py-3 text-[13px] text-muted-foreground">
              No sign-in method is set up on this berth. Its operator sets GOOGLE_CLIENT_ID or GITHUB_CLIENT_ID with their
              secrets, or BERTH_DEV_LOGIN=1 for local development.
            </p>
          ) : null}
        </div>
      )}
    </AuthLayout>
  );
}

function SocialButton({ provider, returnTo }: { readonly provider: SocialProvider; readonly returnTo: string }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <Button
        className="h-9 w-full"
        pending={pending}
        onClick={async () => {
          setPending(true);
          setError(null);
          try {
            await signInWithSocial(provider, returnTo);
          } catch (failure) {
            setError(errorMessage(failure));
            setPending(false);
          }
        }}
      >
        {pending ? null : provider === "github" ? <GitHubIcon /> : <GoogleIcon />}
        {socialLabels[provider]}
      </Button>
      {error ? <ErrorState error={new Error(error)} /> : null}
    </>
  );
}

function EmailForm({ returnTo }: { readonly returnTo: string }) {
  const [mode, setMode] = useState<"sign-in" | "sign-up">("sign-in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      if (mode === "sign-up") await signUpWithEmail({ name: name.trim() || email.split("@")[0]!, email, password });
      else await signInWithEmail({ email, password });
      await queryClient.invalidateQueries({ queryKey: opKey(accountGet) });
      await navigate({ href: returnTo, replace: true });
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(false);
    }
  };

  return (
    <form onSubmit={submit} className="grid gap-3" noValidate>
      {mode === "sign-up" ? (
        <Field label="Name" htmlFor="name">
          <Input id="name" autoComplete="name" value={name} onChange={(event) => setName(event.target.value)} placeholder="Ada Lovelace" />
        </Field>
      ) : null}
      <Field label="Email" htmlFor="email">
        <Input
          id="email"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="you@example.com"
        />
      </Field>
      <Field label="Password" htmlFor="password" hint={mode === "sign-up" ? "At least 8 characters." : undefined}>
        <Input
          id="password"
          type="password"
          autoComplete={mode === "sign-up" ? "new-password" : "current-password"}
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </Field>
      {error ? <ErrorState error={new Error(error)} /> : null}
      <Button type="submit" variant="primary" className="mt-1 h-9 w-full" pending={pending} disabled={!email || !password}>
        {mode === "sign-up" ? "Create account" : "Sign in"}
      </Button>
      <p className="text-center text-[13px] text-muted-foreground">
        {mode === "sign-in" ? "No account yet?" : "Have an account?"}{" "}
        <button
          type="button"
          className="font-medium text-foreground underline-offset-4 hover:underline"
          onClick={() => {
            setMode(mode === "sign-in" ? "sign-up" : "sign-in");
            setError(null);
          }}
        >
          {mode === "sign-in" ? "Create one" : "Sign in"}
        </button>
      </p>
    </form>
  );
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path fill="#4285F4" d="M15.68 8.18c0-.57-.05-1.11-.15-1.64H8v3.1h4.3a3.68 3.68 0 0 1-1.6 2.42v2h2.6c1.52-1.4 2.38-3.46 2.38-5.88" />
      <path fill="#34A853" d="M8 16c2.16 0 3.97-.72 5.3-1.94l-2.6-2a4.8 4.8 0 0 1-7.14-2.52H.88v2.07A8 8 0 0 0 8 16" />
      <path fill="#FBBC05" d="M3.56 9.54a4.8 4.8 0 0 1 0-3.08V4.39H.88a8 8 0 0 0 0 7.22z" />
      <path fill="#EA4335" d="M8 3.18c1.22 0 2.3.42 3.16 1.24l2.3-2.3A8 8 0 0 0 .88 4.39l2.68 2.07A4.77 4.77 0 0 1 8 3.18" />
    </svg>
  );
}
