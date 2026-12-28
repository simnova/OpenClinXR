import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import * as ajvFormatsModule from "ajv-formats";
import { ProviderAuditRecordSchema } from "./index.js";

/**
 * Internal provider-audit validation for `@cellix/provider-contracts`.
 *
 * `validateProviderAuditRecord` was published from the package entrypoint although its
 * only consumer was this package's own test (IS85 pilot, 2026-12-27), so it moved here:
 * the entrypoint no longer exports it, and the colocated test imports it from this
 * module directly. The schema stays public in `index.ts`; this module only reads it.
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
