import { createHmac } from "node:crypto";
import type { AuthIdentity } from "@openclinxr/auth";

// Test-only HS256 signer (node:crypto). Production code verifies tokens via
// verifyAuthToken; tests mint tokens here instead of a published signer.
export function signAuthToken(input: {
  identity: AuthIdentity;
  secret: string;
  expiresInSeconds?: number;
  issuedAt?: number;
}): string {
  if (typeof input.secret !== "string" || input.secret.trim().length === 0) {
    throw new Error("auth_secret_required");
  }
  const subject = input.identity.subject.trim();
  if (subject.length === 0) {
    throw new Error("auth_identity_subject_required");
  }
  if (input.identity.role !== "learner" && input.identity.role !== "faculty" && input.identity.role !== "admin") {
    throw new Error("auth_identity_role_invalid");
  }
  const learnerId = input.identity.learnerId?.trim();
  if (input.identity.role === "learner" && (!learnerId || learnerId.length === 0)) {
    throw new Error("auth_identity_learner_id_required");
  }
  const iat = input.issuedAt ?? Math.floor(Date.now() / 1000);
  const exp = iat + (input.expiresInSeconds ?? 8 * 60 * 60);
  const encodedHeader = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString("base64url");
  const encodedPayload = Buffer.from(
    JSON.stringify({
      sub: subject,
      role: input.identity.role,
      iat,
      exp,
      ...(learnerId ? { learnerId } : {}),
    }),
    "utf8",
  ).toString("base64url");
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = createHmac("sha256", input.secret).update(signingInput, "utf8").digest("base64url");
  return `${signingInput}.${signature}`;
}
