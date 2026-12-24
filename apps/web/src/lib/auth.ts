export interface SignInMethods {
  readonly google: boolean;
  readonly github: boolean;
  readonly email: boolean;
}

export type SocialProvider = "google" | "github";

async function authRequest(path: string, init: { method?: string; body?: unknown } = {}) {
  const response = await fetch(`/t3cloud/auth${path}`, {
    method: init.method ?? "POST",
    credentials: "include",
    headers: init.body === undefined ? { accept: "application/json" } : { "content-type": "application/json", accept: "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await response.text();
  const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!response.ok) {
    const message = typeof json.message === "string" ? json.message : typeof json.error_description === "string" ? json.error_description : `The server answered ${response.status}.`;
    throw new Error(message);
  }
  return json;
}

export async function fetchSignInMethods(): Promise<SignInMethods> {
  const response = await fetch("/t3cloud/sign-in-methods", { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`The server answered ${response.status}.`);
  return (await response.json()) as SignInMethods;
}

export function signInWithEmail(input: { email: string; password: string }) {
  return authRequest("/sign-in/email", { body: input });
}

export function signUpWithEmail(input: { name: string; email: string; password: string }) {
  return authRequest("/sign-up/email", { body: input });
}

export async function signInWithSocial(provider: SocialProvider, returnTo: string) {
  const result = await authRequest("/sign-in/social", {
    body: { provider, callbackURL: returnTo, errorCallbackURL: "/sign-in" },
  });
  if (typeof result.url !== "string") throw new Error("The server did not return a sign-in link.");
  window.location.assign(result.url);
}

export function signOut() {
  return authRequest("/sign-out", { body: {} });
}

export function verifyDeviceCode(userCode: string) {
  return authRequest(`/device?user_code=${encodeURIComponent(userCode)}`, { method: "GET" });
}

export function approveDeviceCode(userCode: string) {
  return authRequest("/device/approve", { body: { userCode } });
}

export function denyDeviceCode(userCode: string) {
  return authRequest("/device/deny", { body: { userCode } });
}
