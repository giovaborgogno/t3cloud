import type { BuildSummary, SandboxState } from "@t3cloud/contract";
import type { Tone } from "../components/ui/status.tsx";

type Build = (typeof BuildSummary)["Type"];

export function buildState(build: Build | null): { label: string; tone: Tone; live: boolean } {
  if (!build) return { label: "Not built", tone: "neutral", live: false };
  switch (build.status) {
    case "queued":
      return { label: "Queued", tone: "info", live: true };
    case "running":
      return { label: "Building", tone: "info", live: true };
    case "ready":
      return { label: "Ready", tone: "success", live: false };
    case "failed":
      return { label: "Failed", tone: "danger", live: false };
    case "canceled":
      return { label: "Canceled", tone: "neutral", live: false };
  }
}

export function isBuilding(build: Build | null) {
  return build?.status === "queued" || build?.status === "running";
}

export function sandboxState(state: (typeof SandboxState)["Type"] | null): { label: string; tone: Tone; live: boolean } {
  switch (state) {
    case null:
      return { label: "No sandbox yet", tone: "neutral", live: false };
    case "starting":
      return { label: "Starting", tone: "info", live: true };
    case "awake":
      return { label: "Awake", tone: "success", live: false };
    case "asleep":
      return { label: "Asleep", tone: "neutral", live: false };
    case "deleting":
      return { label: "Deleting", tone: "warning", live: true };
    case "gone":
      return { label: "Gone", tone: "danger", live: false };
    case "failed":
      return { label: "Failed", tone: "danger", live: false };
  }
}
