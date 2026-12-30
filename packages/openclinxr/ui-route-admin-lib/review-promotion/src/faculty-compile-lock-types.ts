/**
 * Faculty compile-lock REST DTOs (World Compile Graph). Review metadata only:
 * a lock never promotes or publishes a packet. Split out of api-client-types.ts
 * so the frozen admin DTO surface stays within its shrink-only ceiling; the
 * REST route is `save-faculty-compile-lock` under /internal/faculty-compile-locks.
 */

export type PersistFacultyCompileLockInput = {
  scenarioId: string;
  nodeId: string;
  locked: boolean;
  /** True when the faculty member sets the lock itself, which counts as reviewing the case as it is now. */
  reviewed?: boolean;
  /** The case identity the page showed. The server only compares it, and refuses when the case has changed since. */
  seenCaseIdentity?: string;
  /** ActorPhenotypeSchema pointer; only the four constant paths are accepted (400 otherwise). */
  overridePath?: string;
  /**
   * ActorPhenotypeSchema value the override applies (the value half of the
   * `{ op, path, value }` overridePatch the World Compile Graph applies).
   * Opaque review metadata: the store/baker honor of the value is not asserted here.
   */
  overrideValue?: unknown;
};

export type AdminFacultyCompileLockRecord = {
  scenarioId: string;
  updatedAt: string;
  claimBoundary: "faculty_compile_lock_review_metadata_only";
  notEvidenceFor: readonly string[];
  locks: Array<{
    nodeId: string;
    locked: boolean;
    overridePath?: string;
    /**
     * ActorPhenotypeSchema value the override applies (the value half of the
     * `{ op, path, value }` overridePatch), returned so faculty can re-read
     * the phenotype value they saved. Opaque review metadata.
     */
    overrideValue?: unknown;
    /** Case identity the lock was set against, worked out by the server from the saved case. */
    reviewedCaseIdentity?: string;
    /** Case version the lock was set against. */
    reviewedVersion?: number;
  }>;
  /** Identity of the case as it stands now, worked out by the server. */
  currentCaseIdentity?: string;
  /** Version of the case as it stands now. */
  currentCaseVersion?: number;
};

/**
 * The compile-lock slice of the admin control-plane client. Declared here (not on
 * `AdminControlPlaneClient` in api-client-types.ts) because that file is frozen at
 * its shrink-only ceiling; the concrete client type is the intersection
 * `AdminControlPlaneClient & FacultyCompileLockClient`.
 */
export type FacultyCompileLockClient = {
  persistFacultyCompileLock(input: PersistFacultyCompileLockInput): Promise<AdminFacultyCompileLockRecord>;
  /** Stored locks for one case, read back after a reload; absent on older clients, which then list nothing. */
  listFacultyCompileLocks?(input: { scenarioId: string }): Promise<AdminFacultyCompileLockRecord>;
};
