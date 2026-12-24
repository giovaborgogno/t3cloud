import { createHash, randomBytes } from "node:crypto";

export const newVerifier = () => randomBytes(32).toString("base64url");

export const challengeOf = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
