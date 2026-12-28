import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import * as ajvFormatsModule from "ajv-formats";
import { ProviderAuditRecordSchema } from "./index.js";

/**
 * Internal provider-audit validation for `@cellix/provider-contracts`.
 *
 * `validateProviderAuditRecord` is unpublished (IS85, 2026-12-27): its only consumer was
 * this package's own test, and no production code in or outside this package calls it, so
 * it must not be republished from the entrypoint just for tests — and the tests now go
 * through the public `ProviderAuditRecordSchema` instead (see `index.test.ts`). The
 * implementation is retained here, package-internal, beside the public schema it validates;
 * this module is not named in the package `exports` map.
 */

const addFormats = ("default" in ajvFormatsModule ? ajvFormatsModule.default : ajvFormatsModule) as unknown as (
  ajv: Ajv2020,
) => void;
const ajv = new Ajv2020({ allErrors: true });
addFormats(ajv);

type ValidationResult = { ok: true } | { ok: false; errors: string[] };

const providerAuditRecordValidator = ajv.compile(ProviderAuditRecordSchema);

function toResult(valid: boolean, errors: ErrorObject[] | null | undefined): ValidationResult {
  if (valid) {
    return { ok: true };
  }
  return {
    ok: false,
    errors: (errors ?? []).map((error) => `${error.instancePath || "/"} ${error.message ?? "is invalid"}`.trim()),
  };
}

/** Structural + semantic: identity/policy fields must be nonblank. */
export function validateProviderAuditRecord(value: unknown): ValidationResult {
  const structural = toResult(providerAuditRecordValidator(value), providerAuditRecordValidator.errors);
  if (!structural.ok) {
    return structural;
  }

  const audit = value as Record<string, unknown>;
  const blankFields = [
    "requestId",
    "providerId",
    "modelId",
    "modelVersion",
    "modelRuntimeName",
    "requestPolicyId",
    "safetyPolicyVersion",
  ].filter((field) => typeof audit[field] === "string" && (audit[field] as string).trim().length === 0);

  if (blankFields.length > 0) {
    return { ok: false, errors: [`provider audit fields must be nonblank: ${blankFields.join(", ")}`] };
  }

  return { ok: true };
}
