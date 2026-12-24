import { T3CloudError } from "@t3cloud/contract";

const PATH = "/t3cloud/oauth";

async function answer<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as (T & { error?: { code?: string; message?: string } }) | null;
  if (response.ok && body) return body;
  throw new T3CloudError(response.status === 401 ? "unauthenticated" : "invalid_input", body?.error?.message ?? "Something went wrong.");
}

export async function describeAgent(search: string) {
  return answer<{ name: string; destination: string }>(await fetch(`${PATH}/client${search}`));
}

export async function decideAgent(search: string, approve: boolean) {
  const response = await fetch(`${PATH}/decision`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ...Object.fromEntries(new URLSearchParams(search)), approve }),
  });
  return answer<{ redirectTo: string }>(response);
}
