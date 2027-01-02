import { createHmac } from "node:crypto";

export const DEFAULT_DEV_AUTH_SECRET = "openclinxr-local-dev-hmac-secret-v1";

// Dev bearer token (same hand-rolled HMAC-SHA256 JWT as @openclinxr/auth)
// ---------------------------------------------------------------------------

export function signDevToken(input: {
  subject: string;
  role: "learner" | "faculty" | "admin";
  learnerId?: string;
  secret?: string;
}): string {
  const secret = input.secret ?? DEFAULT_DEV_AUTH_SECRET;
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const payload: Record<string, unknown> = {
    sub: input.subject,
    role: input.role,
    iat: now,
    exp: now + 8 * 60 * 60,
  };
  if (input.role === "learner") {
    payload["learnerId"] = input.learnerId ?? input.subject;
  } else if (input.learnerId) {
    payload["learnerId"] = input.learnerId;
  }
  const encodedPayload = base64Url(JSON.stringify(payload));
  const signingInput = `${header}.${encodedPayload}`;
  const signature = createHmac("sha256", secret).update(signingInput, "utf8").digest("base64url");
  return `${signingInput}.${signature}`;
}

function base64Url(value: string): string {
  return Buffer.from(value, "utf8").toString("base64url");
}

export function learnerAuthHeader(learnerId: string): Record<string, string> {
  return { authorization: `Bearer ${signDevToken({ subject: learnerId, role: "learner", learnerId })}` };
}

export function facultyAuthHeader(subject: string): Record<string, string> {
  return { authorization: `Bearer ${signDevToken({ subject, role: "faculty" })}` };
}
