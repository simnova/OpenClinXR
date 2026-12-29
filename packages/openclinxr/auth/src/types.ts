/** Local roles for HMAC-JWT identity (no external IdP). */
export type AuthRole = "learner" | "faculty" | "admin";

export type AuthIdentity = {
  /** Stable subject (JWT `sub`). */
  subject: string;
  role: AuthRole;
  /**
   * Learner scope used for run ownership and session-create attach.
   * Required for `learner`; optional for faculty/admin (may act on behalf).
   */
  learnerId?: string;
  /**
   * Exam form this learner token is scoped to (exam-code sign-in only).
   * Absent on ordinary tokens; when present the API refuses other exams.
   */
  examFormId?: string;
  /**
   * Public id of the exam code that issued this token (exam-code sign-in only).
   * Lets token use re-check the code record, so withdrawal stops a learner
   * who is already signed in. Never the code itself.
   */
  examCodeId?: string;
};

export type VerifyTokenInput = {
  token: string;
  secret: string;
  /** Clock skew tolerance in seconds (default 30). */
  clockToleranceSeconds?: number;
  /** Optional now override (unix seconds). */
  now?: number;
};

export type VerifyTokenResult =
  | { ok: true; identity: AuthIdentity; expiresAt: number }
  | { ok: false; error: "invalid_token" | "token_expired" | "invalid_claims" };

/** Additive single-user default so memory-sink / existing tests keep working. */
export const DEFAULT_DEV_AUTH_IDENTITY: AuthIdentity = Object.freeze({
  subject: "dev_admin",
  role: "admin",
  learnerId: "learner_001",
});

/** Local-only default HMAC secret — never use for production claims. */
export const DEFAULT_DEV_AUTH_SECRET = "openclinxr-local-dev-hmac-secret-v1";

export const AUTH_CLAIM_BOUNDARY = "local_hmac_jwt_not_production_identity_provider" as const;

export const AUTH_NOT_EVIDENCE_FOR = Object.freeze([
  "production_identity_provider",
  "oauth_oidc_federation",
  "multi_tenant_sso",
  "clinical_validity",
  "scoring_validity",
  "quest_readiness",
] as const);
