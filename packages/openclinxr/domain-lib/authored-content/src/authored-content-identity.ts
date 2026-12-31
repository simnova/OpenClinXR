/**
 * Canonical authored-content identity.
 *
 * Same complete recursive canonicalize as `scenario-review-promotion` in `@openclinxr/case-approval`:
 * omit documented non-authored/transient root keys (`review`, `status`) and the nested
 * GraphQL transport key (`__typename`). Do not replace this with a hand-picked field subset.
 */

export const AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX = "authoredContentIdentity:";
export const AUTHORED_CONTENT_IDENTITY_OMITTED_ROOT_KEYS = ["review", "status"] as const;
export const AUTHORED_CONTENT_IDENTITY_OMITTED_NESTED_KEYS = ["__typename"] as const;

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function canonicalizeAuthoredValue(value: unknown, atRoot: boolean): unknown {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeAuthoredValue(item, false));
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => {
      if (record[key] === undefined) {
        return false;
      }
      if ((AUTHORED_CONTENT_IDENTITY_OMITTED_NESTED_KEYS as readonly string[]).includes(key)) {
        return false;
      }
      if (atRoot && (AUTHORED_CONTENT_IDENTITY_OMITTED_ROOT_KEYS as readonly string[]).includes(key)) {
        return false;
      }
      return true;
    })
    .sort((a, b) => Number(a > b) - Number(a < b));
  const canonical: Record<string, unknown> = {};
  for (const key of keys) {
    canonical[key] = canonicalizeAuthoredValue(record[key], false);
  }
  return canonical;
}

/**
 * JSON-like canonical snapshot of authored content. Deep-cloned, so later mutations of the
 * original input cannot change the stored value or its identity.
 */
export function snapshotAuthoredContent<T>(content: T): T {
  return JSON.parse(JSON.stringify(canonicalizeAuthoredValue(content, true))) as T;
}

export function deepFreezeAuthoredContent<T>(value: T): T {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      deepFreezeAuthoredContent(item);
    }
  } else {
    for (const key of Object.keys(value as object)) {
      deepFreezeAuthoredContent((value as Record<string, unknown>)[key]);
    }
  }
  return Object.freeze(value);
}

const CATALOG_SOURCE_MARKER_PREFIX = "catalog_source:";
/** Who submitted a draft for review, and when: a record about the case, not part of it. */
const SUBMITTED_FOR_REVIEW_MARKER_PREFIX = "lifecycle_submit_for_review:";
const NON_AUTHORED_SOURCE_ID_PREFIXES = [CATALOG_SOURCE_MARKER_PREFIX, SUBMITTED_FOR_REVIEW_MARKER_PREFIX];

/**
 * Remove non-authored dressing before hashing: the derived
 * `authoredContentIdentity` field itself, and the admin listing's
 * `catalog_source:*` governance source-id markers. Neither is authored
 * content, so the persisted document and its dressed listing copy must hash
 * identically. The same holds for `lifecycle_submit_for_review:*`: submitting a
 * draft must not cancel sign-offs already given on it. Everything else — hidden facts, rubric, schedule, and every
 * other persisted field — is hashed.
 *
 * U8: the server's own promotion writes are also not authored content. When
 * `governance.validationStageBasis` is present, the case hashes as if it had
 * no basis and were still at `stage_0_synthetic_draft` — exactly the content
 * the four approvals bound to. Without that, the fourth approval's own
 * promotion (stage_1 + basis) moved the identity and cancelled all four.
 * Cases without a basis hash exactly as before.
 */
function withoutNonAuthoredDressing(content: unknown): unknown {
  if (typeof content !== "object" || content === null || Array.isArray(content)) {
    return content;
  }
  const record: Record<string, unknown> = { ...(content as Record<string, unknown>) };
  delete record["authoredContentIdentity"];
  const governance = record["governance"];
  if (typeof governance === "object" && governance !== null && !Array.isArray(governance)) {
    const governanceRecord = governance as Record<string, unknown>;
    const nextGovernance: Record<string, unknown> = { ...governanceRecord };
    if (
      Object.prototype.hasOwnProperty.call(governanceRecord, "validationStageBasis")
      && governanceRecord["validationStageBasis"] !== undefined
    ) {
      delete nextGovernance["validationStageBasis"];
      nextGovernance["validationStage"] = "stage_0_synthetic_draft";
    }
    const sourceIds = governanceRecord["sourceIds"];
    if (Array.isArray(sourceIds)) {
      nextGovernance["sourceIds"] = sourceIds.filter(
        (id) => !(typeof id === "string" && NON_AUTHORED_SOURCE_ID_PREFIXES.some((prefix) => id.startsWith(prefix))),
      );
    }
    record["governance"] = nextGovernance;
  }
  return record;
}

/**
 * Canonical hash of complete authored content minus documented
 * non-authored/transient keys (root `review`/`status`) and listing dressing.
 */
export function authoredContentIdentity(content: unknown): string {
  return fnv1aHex(JSON.stringify(canonicalizeAuthoredValue(withoutNonAuthoredDressing(content), true)));
}

export function authoredContentIdentityEvidenceRef(identity: string): string {
  if (identity.trim().length === 0) {
    throw new Error("authored content identity evidence ref requires a non-empty identity");
  }
  return `${AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX}${identity}`;
}

export function authoredContentIdentityFromEvidenceRefs(evidenceRefs: readonly string[]): string | undefined {
  const found = evidenceRefs.find((ref) => ref.startsWith(AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX));
  return found === undefined ? undefined : found.slice(AUTHORED_CONTENT_IDENTITY_EVIDENCE_PREFIX.length);
}
