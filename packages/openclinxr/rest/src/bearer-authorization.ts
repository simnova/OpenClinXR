import type { AuthIdentity } from "@openclinxr/auth";
import type { ApiAppContext } from "./api-app-context.js";
import { examCodeLearnerTokenStillValid } from "./exam-code-store.js";

/** One bearer decision shared by the HTTP auth middleware and the voice WebSocket upgrade gate. */
export type BearerTokenAuthorization =
  | { ok: true; identity: AuthIdentity }
  | { ok: false; error: string };

/**
 * Verify a bearer token through the app context verifier (the API's own
 * tokens and Entra tokens alike) and apply the exam-code scope rule: a
 * token from a withdrawn or ended exam code is refused with the same plain
 * invalid-token answer everywhere it is presented. Never carries the token.
 */
export async function authorizeBearerToken(ctx: ApiAppContext, bearerToken: string): Promise<BearerTokenAuthorization> {
  const verified = await ctx.auth.bearerVerifier.verify(bearerToken);
  if (!verified.ok) {
    return { ok: false, error: verified.error };
  }
  if (!(await examCodeLearnerTokenStillValid(ctx, verified.identity))) {
    return { ok: false, error: "invalid_token" };
  }
  return { ok: true, identity: verified.identity };
}
