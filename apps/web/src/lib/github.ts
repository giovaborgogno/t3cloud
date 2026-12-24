import { githubAuth, type InputOf, type OutputOf } from "@t3cloud/contract";
import { call } from "./api.ts";

const destination = "t3cloud.github.return";
const channel = "t3cloud.github.channel";
const result = "t3cloud.github.picker";

export function sendToGitHub(target: Window, output: OutputOf<typeof githubAuth>) {
  if (!output.url || new URL(output.url).origin !== "https://github.com") throw new Error("Invalid GitHub redirect.");
  if (!output.manifest) return target.location.replace(output.url);
  const form = target.document.createElement("form");
  form.method = "POST";
  form.action = output.url;
  const field = target.document.createElement("input");
  field.type = "hidden";
  field.name = "manifest";
  field.value = output.manifest;
  form.append(field);
  target.document.body.append(form);
  form.submit();
}

export async function startGitHub(input: InputOf<typeof githubAuth>, events?: BroadcastChannel) {
  const target = events ? window.open("about:blank", "_blank") : window;
  if (!target) throw new Error("Allow a new tab for GitHub to keep your unsaved changes.");
  try {
    if (events) target.opener = null;
    const output = await call(githubAuth, input);
    target.sessionStorage.setItem(destination, location.pathname);
    if (events) target.sessionStorage.setItem(channel, events.name);
    else target.sessionStorage.removeItem(channel);
    sendToGitHub(target, output);
  } catch (error) {
    if (events) target.close();
    throw error;
  }
}

export function returnFromGitHub() {
  const path = sessionStorage.getItem(destination) ?? "";
  const id = sessionStorage.getItem(channel);
  sessionStorage.removeItem(destination);
  sessionStorage.removeItem(channel);
  if (id) {
    const events = new BroadcastChannel(id);
    events.postMessage("connected");
    events.close();
    window.close();
    return;
  }
  if (path === "/onboarding") return location.replace(path);
  const to = /^\/(credentials|environments\/[\w-]+)$/.test(path) ? path : "/credentials";
  if (to.startsWith("/environments/")) sessionStorage.setItem(result, to);
  location.replace(to);
}

export function shouldOpenGitHubPicker() {
  const path = sessionStorage.getItem(result);
  sessionStorage.removeItem(result);
  return path === location.pathname;
}
