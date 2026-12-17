import { accountGet } from "@berth/contract";
import { Link, useLocation, useSearch } from "@tanstack/react-router";
import { CheckCircle2, XCircle } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Button, buttonVariants } from "../components/ui/button.tsx";
import { Field } from "../components/ui/field.tsx";
import { Input } from "../components/ui/input.tsx";
import { ErrorState, Loading } from "../components/ui/states.tsx";
import { errorMessage, isUnauthenticated, useOp } from "../lib/api.ts";
import { approveDeviceCode, denyDeviceCode, verifyDeviceCode } from "../lib/auth.ts";
import { AuthLayout } from "./auth-layout.tsx";

export function DevicePage() {
  const search = useSearch({ strict: false }) as { user_code?: string };
  const location = useLocation();
  const account = useOp(accountGet, {}, { retry: false });
  const [code, setCode] = useState(search.user_code ?? "");
  const [pending, setPending] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<"approved" | "denied" | null>(null);

  const decide = async (decision: "approve" | "deny") => {
    const userCode = code.trim().toUpperCase();
    setPending(decision);
    setError(null);
    try {
      await verifyDeviceCode(userCode);
      if (decision === "approve") await approveDeviceCode(userCode);
      else await denyDeviceCode(userCode);
      setResult(decision === "approve" ? "approved" : "denied");
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPending(null);
    }
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void decide("approve");
  };

  if (result)
    return (
      <AuthLayout title={result === "approved" ? "Signed in" : "Request denied"}>
        <div className="flex flex-col items-center gap-3 text-center">
          {result === "approved" ? <CheckCircle2 className="size-8 text-success" /> : <XCircle className="size-8 text-muted-foreground" />}
          <p className="text-[13px] text-muted-foreground">
            {result === "approved"
              ? "The CLI is signed in as you. You can close this tab and go back to your terminal."
              : "The CLI was not signed in. You can close this tab."}
          </p>
        </div>
      </AuthLayout>
    );

  return (
    <AuthLayout title="Sign in the berth CLI" description="Approve this only if you just ran berth login and the code matches your terminal.">
      {account.isPending ? (
        <Loading className="justify-center" />
      ) : account.isError ? (
        isUnauthenticated(account.error) ? (
          <div className="grid gap-3 text-center">
            <p className="text-[13px] text-muted-foreground">Sign in to berth first, then approve the code.</p>
            <Link to="/sign-in" search={{ redirect: location.href }} className={buttonVariants({ variant: "primary", className: "h-9 w-full" })}>
              Sign in
            </Link>
          </div>
        ) : (
          <ErrorState error={account.error} onRetry={() => account.refetch()} />
        )
      ) : (
        <form onSubmit={submit} noValidate className="grid gap-3">
          <Field label="Code" htmlFor="user-code">
            <Input
              id="user-code"
              value={code}
              autoFocus={!code}
              autoComplete="off"
              spellCheck={false}
              placeholder="ABCD-EFGH"
              className="h-10 text-center font-mono text-[16px] tracking-[0.2em] uppercase"
              onChange={(event) => setCode(event.target.value)}
            />
          </Field>
          <p className="text-[12.5px] text-muted-foreground">
            Signs in as <span className="font-medium text-foreground">{account.data.user.email}</span>.
          </p>
          {error ? <ErrorState error={new Error(error)} /> : null}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <Button className="h-9" pending={pending === "deny"} disabled={!code.trim() || pending !== null} onClick={() => decide("deny")}>
              Deny
            </Button>
            <Button type="submit" variant="primary" className="h-9" pending={pending === "approve"} disabled={!code.trim() || pending !== null}>
              Approve
            </Button>
          </div>
        </form>
      )}
    </AuthLayout>
  );
}
