import { connectionsList, type OutputOf } from "@t3cloud/contract";

export const hasPairedApp = (connections: OutputOf<typeof connectionsList>) => connections.some(({ kind }) => kind === "app");
