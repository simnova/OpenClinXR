/**
 * THE DURABLE RECORD, PINNED STRUCTURALLY RATHER THAN IMPORTED.
 *
 * The authoritative declaration is `@openclinxr/session-state/accepted-scene-plan`, which also owns
 * `requireAcceptedScenePlan` and `acceptedScenePlanProblems` — the durable read and its validation.
 * This package cannot import it. Measured, both directions:
 *
 *  - session-state importing asset-registry is refused by `workspace-architecture.test.ts:1271`,
 *    which pins session-state's dependencies by EXACT EQUALITY to `@openclinxr/shared-schemas` alone;
 *  - asset-registry importing session-state resolves, but adding the edge rewrites `pnpm-lock.yaml`,
 *    a repository-root file outside every frozen write root on this card. This card's own verifier
 *    fails an out-of-scope changed file, correctly, and weakening that clause to admit the lockfile
 *    would be the contract weakening the card forbids.
 *
 * So the shape is restated here, which is the pattern `review-workflow/accepted-scene-plan-review.ts`
 * already uses at the same boundary and for the same reason. The two declarations cannot drift
 * silently: the behavior test assigns a session-state record to this type and compares the two field
 * sets at runtime.
 *
 * The DIVISION is the point, and it is not arbitrary. session-state answers "is this a well-formed
 * durable record" — the durable concern. This module answers "does the world still match what it
 * bound" — the replay concern, which needs the solver. Neither validates the other's question, so
 * there is exactly one implementation of each.
 *
 * Surface S6 moved this declaration out of `accepted-scene-plan-evidence-mod.ts`: it is the
 * frozen-plan data model core freeze/admission/replay build and refuse on (BEHAVIOUR), not
 * evidence about a plan. The admission comparison that consumes it is
 * `scene-plan-admission-comparison.ts`; the repair verifier is the
 * `accepted-scene-plan-evidence-mod.ts` remainder.
 */
export type DurableAcceptedScenePlanRecord = {
  schemaVersion: string;
  planId: string;
  planRevision: string;
  durableStore: "database_source_of_truth";
  run: { stationRunId: string; sessionId: string; acceptedAtIso: string };
  case: {
    caseId: string;
    caseVersion: number;
    caseSourceVersion: string;
    caseContentSha256: string;
    stationId: string;
    environmentId: string;
    /** Which role this case's frozen bedside approach drives to walk — see the session-state twin. */
    walkerRole: string;
  };
  bundle: { bundleId: string; bundleSha256: string };
  instances: Array<{
    instanceId: string;
    kind: "support" | "actor" | "equipment";
    contentId: string;
    assetPath?: string | undefined;
    assetSha256?: string | undefined;
    byteCount?: number | undefined;
  }>;
  revisions: {
    solverVersion: string;
    rigRevision: string;
    clipRevision: string;
    geometryRevision: string;
    rubricVersion: string;
  };
  variation: { seed: string; variationIndex: number };
  resolvedLayout: {
    approachSide: "patient_left" | "patient_right";
    standoffMeters: number;
    targetPosition: { x: number; y: number; z: number };
    targetHeadingRadians: number;
    floorFrameId: string;
    observedObstacleIds: string[];
    waypointCount: number;
    routeLengthMeters: number;
    /**
     * Present only when the straight route was blocked and the grid-A* planner
     * (`route-planner-mod.ts`) found a clear detour around inflated fixture footprints. Format:
     * `[start, ...corners, target]` in world XZ; see `layout-solve-mod.ts`'s `RouteWaypoint` doc.
     */
    routeWaypoints?: ReadonlyArray<{ x: number; z: number }> | undefined;
  };
  arrival: {
    arrivalErrorMeters: number;
    settledHeadingErrorDegrees: number;
    stoppedSeconds: number;
    stoppedRootTravelMeters: number;
  };
  acknowledgment: {
    acknowledgedBy: string;
    acknowledgedAtIso: string;
    acknowledgedPlanRevision: string;
  };
  eventOrder: Array<{ sequence: number; eventId: string; eventType: string; atSecond: number }>;
  dialogueTurnIds: string[];
};
