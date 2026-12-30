import type { CompileEdge } from "@openclinxr/ui-shared/admin-compile-graph-canvas";
import { Input, Select, Space, Switch, type TableColumnsType, Tag, Typography } from "antd";
import { type ReactElement, useEffect, useMemo, useRef, useState } from "react";
import type { ScenarioSceneGenerationPipelineWorkOrderQueue } from "@ui-route-admin-lib/review-promotion";
import type { FacultyCompileLockClient } from "@ui-route-admin-lib/review-promotion";

/** Stored locks read back for one case; structurally the client's lock record. */
type StoredFacultyCompileLockRecord = {
  locks: Array<{
    nodeId: string;
    locked: boolean;
    overridePath?: string;
    overrideValue?: unknown;
    reviewedCaseIdentity?: string;
    reviewedVersion?: number;
  }>;
  currentCaseIdentity?: string;
  currentCaseVersion?: number;
};

/** ActorPhenotypeSchema pointer paths a faculty compile lock may override. Review metadata only. */
const FACULTY_COMPILE_OVERRIDE_PATHS = [
  "/garmentLayers",
  "/clothing_style",
  "/wardrobeRole",
  "/fabricPalette",
] as const;

export type FacultyCompileOverridePath = (typeof FACULTY_COMPILE_OVERRIDE_PATHS)[number];

export type FacultyCompileLockRow = {
  rowId: string;
  kind: "actor" | "equipment";
  compileSubject: string;
  locked: boolean;
  /** Optional ActorPhenotypeSchema pointer the lock applies to; only the four constant paths are allowed. */
  overridePath?: FacultyCompileOverridePath;
  /**
   * Optional ActorPhenotypeSchema VALUE the override applies (the value half of the
   * `{ op, path, value }` overridePatch). Persisted with overridePath so the faculty
   * override writes a value, not only a JSON-pointer path.
   */
  overrideValue?: unknown;
  /**
   * Evidence.v1 compile-node contentHash for the row's compile-graph node
   * (`actor:<subject>:wardrobe` / `equip:<subject>`), so a lock is reviewable
   * without reading the evidence JSON. sha256 of the artifact bytes, never a
   * placeholder literal; undefined when the evidence report carries no node
   * for the subject or the node records no artifact hash.
   */
  contentHash?: string;
  /**
   * Evidence.v1 staleness of the row's compile node (WCG dirty rule "unknown
   * edge = dirty"): true when the evidence node for this row is locked
   * (`lock.locked`) but records no current artifact hash — contentHash null
   * (artifact not on disk / never baked) or a lock whose lockedContentHash
   * differs from the node's current contentHash (artifact re-baked after the
   * lock). False when the node is unlocked, absent, or records a matching
   * current hash. Review metadata only.
   */
  stale: boolean;
  /** LLM/case transfer proposal for this node (W13). Lock table stays SSOT for lock/override. */
  llmProposed?: string;
  /** Faculty-accepted value for this node (locked override, bind, or "proposed"). */
  facultyAccepted?: string;
  /** Scenario version the faculty lock reviewed. Optional; omitted on queue-derived rows. */
  reviewedVersion?: number;
  /**
   * Authored scenario content identity the lock reviewed. Distinct from compile-node
   * contentHash (artifact bytes). Optional; omitted on queue-derived rows.
   */
  authoredContentIdentity?: string;
  /** Built-file hash the lock reviewed, when known. Distinct from contentHash, which is the hash now. */
  reviewedContentHash?: string;
  /** Authored scenario content identity of the case as it stands now, when the server reported it. */
  currentCaseIdentity?: string;
  /** Scenario version of the case as it stands now, when the server reported it. */
  currentCaseVersion?: number;
  /** Why a locked row is out of date, when that is known. */
  staleReason?: FacultyCompileLockStaleReason;
};

export type FacultyCompileLockStaleReason =
  | "case_text_changed"
  | "built_file_changed"
  | "locked_before_case_changes_tracked";

/**
 * Structural slice of an evidence.v1 compile node the lock table reads
 * (`openclinxr.encounter-materialization-evidence.v1` compileNodes). The
 * ui-admin client has no full evidence DTO yet, so only the fields the lock
 * review surface consumes are declared.
 */
export type EvidenceCompileNode = {
  nodeId: string;
  contentHash: string | null;
  lock?: {
    locked?: boolean;
    lockedContentHash?: string | null;
  };
};

/**
 * Resolve the evidence.v1 compile node for a lock row and stamp its review
 * metadata: contentHash (the compiled artifact hash the lock applies to) and
 * stale (WCG dirty rule — a lock whose node records no current artifact hash
 * is stale). Actor rows read the split wardrobe node the lock applies to
 * (`actor:<subject>:wardrobe`), falling back to the unsplit Phase 0 node;
 * equipment rows read `equip:<subject>`.
 */
export function resolveFacultyCompileLockEvidence(
  row: FacultyCompileLockRow,
  evidenceCompileNodes: readonly EvidenceCompileNode[] | undefined,
): { contentHash?: string; stale: boolean; reviewedContentHash?: string } {
  if (!evidenceCompileNodes) {
    return { stale: false };
  }
  const nodeIdCandidates =
    row.kind === "actor"
      ? [`actor:${row.compileSubject}:wardrobe`, `actor:${row.compileSubject}`]
      : [`equip:${row.compileSubject}`];
  const node = evidenceCompileNodes.find((candidate) => nodeIdCandidates.includes(candidate.nodeId));
  const contentHash = node?.contentHash ?? undefined;
  const locked = node?.lock?.locked === true;
  const lockedContentHash = node?.lock?.lockedContentHash ?? undefined;
  const lockHashMoved =
    node?.lock?.lockedContentHash != null && node.lock.lockedContentHash !== node.contentHash;
  const stale = locked && (contentHash === undefined || lockHashMoved);
  return {
    ...(contentHash === undefined ? {} : { contentHash }),
    stale,
    ...(lockedContentHash === undefined ? {} : { reviewedContentHash: lockedContentHash }),
  };
}

/**
 * Faculty compile/materialization lock rows derived from scene pipeline actor and equipment ids.
 * Review metadata only: locked stays false until the faculty compile-lock store is written.
 * When evidence.v1 compile nodes are supplied, each row also carries the compiled
 * artifact contentHash and staleness for its compile-graph node.
 */
function buildFacultyCompileLockRows(
  sceneGenerationPipelineQueue: ScenarioSceneGenerationPipelineWorkOrderQueue,
  evidenceCompileNodes?: readonly EvidenceCompileNode[],
): FacultyCompileLockRow[] {
  const rows: FacultyCompileLockRow[] = [];
  const seenRowIds = new Set<string>();
  const appendRow = (row: FacultyCompileLockRow): void => {
    if (seenRowIds.has(row.rowId)) {
      return;
    }
    seenRowIds.add(row.rowId);
    rows.push(row);
  };
  for (const workOrder of sceneGenerationPipelineQueue.workOrders) {
    const actorSubjects = workOrder.actorWorkOrders.length > 0
      ? workOrder.actorWorkOrders.map((actorWorkOrder) => actorWorkOrder.actorId)
      : workOrder.characterAssetIds;
    for (const actorSubject of actorSubjects) {
      const baseRow: FacultyCompileLockRow = { rowId: `lock:actor:${actorSubject}`, kind: "actor", compileSubject: actorSubject, locked: false, stale: false };
      appendRow({ ...baseRow, ...resolveFacultyCompileLockEvidence(baseRow, evidenceCompileNodes) });
    }
    for (const equipmentAssetId of workOrder.equipmentAssetIds) {
      const baseRow: FacultyCompileLockRow = { rowId: `lock:equipment:${equipmentAssetId}`, kind: "equipment", compileSubject: equipmentAssetId, locked: false, stale: false };
      appendRow({ ...baseRow, ...resolveFacultyCompileLockEvidence(baseRow, evidenceCompileNodes) });
    }
  }
  return rows;
}

/**
 * True when a lock reviewed a different authored scenario identity or version
 * than the case as it stands now (`next` carries the current fields). The
 * reviewed fields stay on the merged row, so this keeps answering true on
 * every later refresh until the lock is set again.
 */
function facultyCompileLockIdentityMoved(
  reviewed: FacultyCompileLockRow,
  current: FacultyCompileLockRow,
): boolean {
  if (
    reviewed.authoredContentIdentity !== undefined &&
    current.currentCaseIdentity !== undefined &&
    reviewed.authoredContentIdentity !== current.currentCaseIdentity
  ) {
    return true;
  }
  if (
    reviewed.reviewedVersion !== undefined &&
    current.currentCaseVersion !== undefined &&
    reviewed.reviewedVersion !== current.currentCaseVersion
  ) {
    return true;
  }
  return false;
}

/**
 * Merges stored and session lock state onto freshly derived rows by rowId.
 * Session locks (set in this page since it loaded) win over stored locks;
 * either way the reviewed identity, version, and built-file hash the lock was
 * set against stay on the row, so a lock whose case or built file has moved
 * stays out of date, with its reason, on every refresh until it is set again.
 * Review metadata only.
 */
function mergeFacultyCompileLockRows(
  nextRows: FacultyCompileLockRow[],
  storedRows: readonly FacultyCompileLockRow[],
  sessionRows: readonly FacultyCompileLockRow[],
): FacultyCompileLockRow[] {
  const storedById = new Map(storedRows.map((row) => [row.rowId, row]));
  const sessionById = new Map(sessionRows.map((row) => [row.rowId, row]));
  return nextRows.map((row) => {
    const session = sessionById.get(row.rowId);
    const state = session ?? storedById.get(row.rowId);
    if (!state) {
      return withoutReviewedContentHash(row);
    }
    const locked = state.locked;
    if (!locked) {
      return withoutReviewedContentHash({
        ...row,
        locked: false,
        ...(state.overridePath === undefined ? {} : { overridePath: state.overridePath }),
        ...(state.overrideValue === undefined ? {} : { overrideValue: state.overrideValue }),
      });
    }
    const reviewedContentHash = state.reviewedContentHash ?? row.reviewedContentHash;
    const staleReason: FacultyCompileLockStaleReason | undefined = facultyCompileLockIdentityMoved(state, row)
      ? "case_text_changed"
      : reviewedContentHash !== undefined && row.contentHash !== reviewedContentHash
        ? "built_file_changed"
        : state.authoredContentIdentity === undefined &&
            (row.currentCaseIdentity !== undefined || row.currentCaseVersion !== undefined)
          ? "locked_before_case_changes_tracked"
          : session === undefined && row.stale
            ? "built_file_changed"
            : undefined;
    return {
      ...row,
      locked,
      stale: staleReason !== undefined,
      ...(staleReason === undefined ? {} : { staleReason }),
      ...(state.authoredContentIdentity === undefined ? {} : { authoredContentIdentity: state.authoredContentIdentity }),
      ...(state.reviewedVersion === undefined ? {} : { reviewedVersion: state.reviewedVersion }),
      ...(reviewedContentHash === undefined ? {} : { reviewedContentHash }),
      ...(state.overridePath === undefined ? {} : { overridePath: state.overridePath }),
      ...(state.overrideValue === undefined ? {} : { overrideValue: state.overrideValue }),
    };
  });
}

function withoutReviewedContentHash(row: FacultyCompileLockRow): FacultyCompileLockRow {
  if (row.reviewedContentHash === undefined) {
    return row;
  }
  const { reviewedContentHash: _reviewedContentHash, ...rest } = row;
  return rest;
}

/**
 * Resolve a faculty compile lock row to the compile-graph nodeId and its owning
 * scenario (the workOrder that derived the row). Actor rows lock the split
 * wardrobe baker (`actor:<subject>:wardrobe`) so the World Compile Graph runner
 * skips the bake at baker granularity. Returns undefined when the queue is not
 * loaded yet or the subject is not on any workOrder.
 */
export function findFacultyCompileLockContext(
  sceneGenerationPipelineQueue: ScenarioSceneGenerationPipelineWorkOrderQueue | undefined,
  compileSubject: string,
  kind: FacultyCompileLockRow["kind"],
): { scenarioId: string; nodeId: string } | undefined {
  if (!sceneGenerationPipelineQueue) {
    return undefined;
  }
  const nodeId = kind === "actor" ? `actor:${compileSubject}:wardrobe` : `equip:${compileSubject}`;
  for (const workOrder of sceneGenerationPipelineQueue.workOrders) {
    if (kind === "actor") {
      const actorIds = workOrder.actorWorkOrders.length > 0
        ? workOrder.actorWorkOrders.map((actorWorkOrder) => actorWorkOrder.actorId)
        : workOrder.characterAssetIds;
      if (actorIds.includes(compileSubject)) {
        return { scenarioId: workOrder.scenarioId, nodeId };
      }
    } else if (workOrder.equipmentAssetIds.includes(compileSubject)) {
      return { scenarioId: workOrder.scenarioId, nodeId };
    }
  }
  return undefined;
}

/** Stamp the server-reported current case identity/version for the row's scenario onto a derived row. */
function withCurrentCaseFields(
  row: FacultyCompileLockRow,
  queue: ScenarioSceneGenerationPipelineWorkOrderQueue,
  storedByScenario: Readonly<Record<string, StoredFacultyCompileLockRecord>>,
): FacultyCompileLockRow {
  const context = findFacultyCompileLockContext(queue, row.compileSubject, row.kind);
  const record = context === undefined ? undefined : storedByScenario[context.scenarioId];
  return {
    ...row,
    ...(record?.currentCaseIdentity === undefined ? {} : { currentCaseIdentity: record.currentCaseIdentity }),
    ...(record?.currentCaseVersion === undefined ? {} : { currentCaseVersion: record.currentCaseVersion }),
  };
}

/** Lock-state rows built from the stored locks read back for each scenario in the queue. */
function storedLockStateRows(
  baseRows: readonly FacultyCompileLockRow[],
  queue: ScenarioSceneGenerationPipelineWorkOrderQueue,
  storedByScenario: Readonly<Record<string, StoredFacultyCompileLockRecord>>,
): FacultyCompileLockRow[] {
  const rows: FacultyCompileLockRow[] = [];
  for (const row of baseRows) {
    const context = findFacultyCompileLockContext(queue, row.compileSubject, row.kind);
    const record = context === undefined ? undefined : storedByScenario[context.scenarioId];
    const unsplitNodeId = `actor:${row.compileSubject}`;
    const lock = record?.locks.find(
      (candidate) => candidate.nodeId === context?.nodeId || (row.kind === "actor" && candidate.nodeId === unsplitNodeId),
    );
    if (!lock) {
      continue;
    }
    const overridePath = lock.overridePath !== undefined &&
      (FACULTY_COMPILE_OVERRIDE_PATHS as readonly string[]).includes(lock.overridePath)
      ? (lock.overridePath as FacultyCompileOverridePath)
      : undefined;
    rows.push({
      ...row,
      locked: lock.locked,
      ...(overridePath === undefined ? {} : { overridePath }),
      ...(lock.overrideValue === undefined ? {} : { overrideValue: lock.overrideValue }),
      ...(lock.reviewedCaseIdentity === undefined ? {} : { authoredContentIdentity: lock.reviewedCaseIdentity }),
      ...(lock.reviewedVersion === undefined ? {} : { reviewedVersion: lock.reviewedVersion }),
    });
  }
  return rows;
}

/**
 * Stored World Compile Graph edges from evidence.v1 — the `compileEdges` field
 * a compile run stamps on `openclinxr.encounter-materialization-evidence.v1`
 * reports. Same {from,to,kind} shape as CompileEdge; node ids are the same
 * compile-graph node ids the lock table locks (`actor:<subject>:body|:wardrobe`,
 * `equip:<id>`).
 */
export type EvidenceCompileEdges = ReadonlyArray<{ from: string; to: string; kind: string }>;

/**
 * Compile/materialization dependency edges for the read-only graph canvas.
 * Prefers the STORED evidence.v1 compileEdges when a compiled evidence report
 * is supplied (`compileEdgesFromEvidence !== undefined` — a compile that ran
 * is authoritative, even when it recorded no edges). Falls back to deriving
 * edges from the same scene pipeline actor-equipment pairs as the faculty
 * compile lock rows: each actor subject contributes a body -> wardrobe bake
 * edge plus one wardrobe -> equipment edge per equipment asset on the actor's
 * work order. Node ids mirror the compile-graph node ids the lock table locks
 * (`actor:<subject>:wardrobe`, `equip:<id>`). Keeps the read-only graph canvas
 * non-empty whenever the lock table is non-empty; metadata only, no lock state
 * is implied.
 */
function buildCompileEdges(
  sceneGenerationPipelineQueue: ScenarioSceneGenerationPipelineWorkOrderQueue,
  compileEdgesFromEvidence?: EvidenceCompileEdges,
): CompileEdge[] {
  if (compileEdgesFromEvidence !== undefined) {
    return compileEdgesFromEvidence.map((edge) => ({ from: edge.from, to: edge.to, kind: edge.kind }));
  }
  const edges: CompileEdge[] = [];
  const seenEdgeKeys = new Set<string>();
  for (const workOrder of sceneGenerationPipelineQueue.workOrders) {
    const actorSubjects = workOrder.actorWorkOrders.length > 0
      ? workOrder.actorWorkOrders.map((actorWorkOrder) => actorWorkOrder.actorId)
      : workOrder.characterAssetIds;
    for (const actorSubject of actorSubjects) {
      const wardrobeNodeId = `actor:${actorSubject}:wardrobe`;
      const bodyEdgeKey = `actor:${actorSubject}:body\u0000${wardrobeNodeId}`;
      if (!seenEdgeKeys.has(bodyEdgeKey)) {
        seenEdgeKeys.add(bodyEdgeKey);
        edges.push({ from: `actor:${actorSubject}:body`, to: wardrobeNodeId, kind: "body_to_clothing" });
      }
      for (const equipmentAssetId of workOrder.equipmentAssetIds) {
        const equipmentNodeId = `equip:${equipmentAssetId}`;
        const edgeKey = `${wardrobeNodeId}\u0000${equipmentNodeId}`;
        if (seenEdgeKeys.has(edgeKey)) {
          continue;
        }
        seenEdgeKeys.add(edgeKey);
        edges.push({ from: wardrobeNodeId, to: equipmentNodeId, kind: "wardrobe_to_equipment" });
      }
    }
  }
  return edges;
}

/**
 * Parent-owned faculty compile lock rows: seeded from the scene pipeline queue,
 * with the stored locks for each queued case read back through the client so a
 * reload shows them again. Session toggles are kept as lock state and win over
 * the stored record until the page reloads; persisted to the compile-lock
 * store on each toggle (the World Compile Graph compile runner reads
 * .openclinxr/compile-locks/<scenarioId>.json). Evidence.v1 compile nodes stamp
 * contentHash/staleness onto each row when supplied. Review metadata only.
 */
export function useFacultyCompileLocks(
  sceneGenerationPipelineQueue: ScenarioSceneGenerationPipelineWorkOrderQueue | undefined,
  controlPlaneClient: FacultyCompileLockClient,
  compileEdgesFromEvidence?: EvidenceCompileEdges,
  evidenceCompileNodes?: readonly EvidenceCompileNode[],
): {
  facultyCompileLockRows: FacultyCompileLockRow[];
  handleFacultyCompileLockChange: (rowId: string, locked: boolean) => void;
  handleFacultyCompileOverrideChange: (rowId: string, overridePath: FacultyCompileOverridePath | undefined) => void;
  handleFacultyCompileOverrideValueChange: (rowId: string, overrideValue: unknown) => void;
  compileEdges: CompileEdge[];
} {
  const [storedByScenario, setStoredByScenario] = useState<Record<string, StoredFacultyCompileLockRecord>>({});
  const [sessionLockRows, setSessionLockRows] = useState<FacultyCompileLockRow[]>([]);
  const clientRef = useRef(controlPlaneClient);
  clientRef.current = controlPlaneClient;

  // Read again whenever the queue reloads or the page gets the focus back, so a
  // case edited in another tab or by a colleague marks its locks out of date.
  const [reloadCount, setReloadCount] = useState(0);
  const reloadStoredLocks = (): void => setReloadCount((count) => count + 1);
  useEffect(() => {
    window.addEventListener("focus", reloadStoredLocks);
    return () => window.removeEventListener("focus", reloadStoredLocks);
  }, []);
  useEffect(() => {
    const listFacultyCompileLocks = clientRef.current.listFacultyCompileLocks;
    if (!sceneGenerationPipelineQueue || !listFacultyCompileLocks) {
      return;
    }
    let active = true;
    for (const scenarioId of new Set(sceneGenerationPipelineQueue.workOrders.map((workOrder) => workOrder.scenarioId))) {
      void listFacultyCompileLocks({ scenarioId })
        .then((record) => {
          if (active && record.locks) {
            setStoredByScenario((current) => ({ ...current, [scenarioId]: record }));
          }
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
    };
  }, [sceneGenerationPipelineQueue, reloadCount]);

  const facultyCompileLockRows = useMemo(() => {
    if (!sceneGenerationPipelineQueue) {
      return [];
    }
    const baseRows = buildFacultyCompileLockRows(sceneGenerationPipelineQueue, evidenceCompileNodes).map((row) =>
      withCurrentCaseFields(row, sceneGenerationPipelineQueue, storedByScenario),
    );
    return mergeFacultyCompileLockRows(
      baseRows,
      storedLockStateRows(baseRows, sceneGenerationPipelineQueue, storedByScenario),
      sessionLockRows,
    );
  }, [sceneGenerationPipelineQueue, evidenceCompileNodes, storedByScenario, sessionLockRows]);

  const upsertSessionLockRow = (snapshot: FacultyCompileLockRow): void => {
    setSessionLockRows((current) =>
      current.some((candidate) => candidate.rowId === snapshot.rowId)
        ? current.map((candidate) => (candidate.rowId === snapshot.rowId ? snapshot : candidate))
        : [...current, snapshot],
    );
  };

  // Persist each faculty lock/override toggle to the compile-lock store (the World
  // Compile Graph compile runner reads .openclinxr/compile-locks/<scenarioId>.json).
  // The compile-lock client surface lives in faculty-compile-lock-types.ts as
  // FacultyCompileLockClient.
  // The page first shows the new state, then what the server answered: the case
  // it recorded the review for, or, when it refused, the state that is stored.
  const persistCompileLock = (row: FacultyCompileLockRow, patch: { locked: boolean; reviewed?: boolean; overridePath: FacultyCompileOverridePath | undefined; overrideValue: unknown }): void => {
    const context = findFacultyCompileLockContext(sceneGenerationPipelineQueue, row.compileSubject, row.kind);
    if (!context) {
      return;
    }
    void controlPlaneClient
      .persistFacultyCompileLock({
        scenarioId: context.scenarioId,
        nodeId: context.nodeId,
        locked: patch.locked,
        ...(patch.reviewed ? { reviewed: true } : {}),
        ...(patch.reviewed && row.currentCaseIdentity !== undefined ? { seenCaseIdentity: row.currentCaseIdentity } : {}),
        ...(patch.overridePath === undefined ? {} : { overridePath: patch.overridePath }),
        ...(patch.overrideValue === undefined ? {} : { overrideValue: patch.overrideValue }),
      })
      .then((record) => {
        const saved = record.locks?.find((lock) => lock.nodeId === context.nodeId);
        if (!saved) {
          return;
        }
        setStoredByScenario((current) => ({ ...current, [context.scenarioId]: record }));
        setSessionLockRows((current) => current.map((candidate) => candidate.rowId !== row.rowId || !candidate.locked || !saved.locked
          ? candidate
          : {
              ...candidate,
              ...(saved.reviewedCaseIdentity === undefined ? {} : { authoredContentIdentity: saved.reviewedCaseIdentity }),
              ...(saved.reviewedVersion === undefined ? {} : { reviewedVersion: saved.reviewedVersion }),
            }));
      })
      .catch(() => {
        setSessionLockRows((current) => current.filter((candidate) => candidate.rowId !== row.rowId));
        reloadStoredLocks();
      });
  };
  const handleFacultyCompileLockChange = (rowId: string, locked: boolean): void => {
    const row = facultyCompileLockRows.find((candidate) => candidate.rowId === rowId);
    if (!row) {
      return;
    }
    // Setting the lock counts as reviewing the case and built file as they are
    // now; switching it off keeps the reviewed fields but no longer locks.
    upsertSessionLockRow({
      ...row,
      locked,
      stale: false,
      ...(locked && row.currentCaseIdentity !== undefined ? { authoredContentIdentity: row.currentCaseIdentity } : {}),
      ...(locked && row.currentCaseVersion !== undefined ? { reviewedVersion: row.currentCaseVersion } : {}),
      ...(locked && row.contentHash !== undefined ? { reviewedContentHash: row.contentHash } : {}),
    });
    persistCompileLock(row, { locked, reviewed: locked, overridePath: row.overridePath, overrideValue: row.overrideValue });
  };
  const handleFacultyCompileOverrideChange = (rowId: string, overridePath: FacultyCompileOverridePath | undefined): void => {
    const row = facultyCompileLockRows.find((candidate) => candidate.rowId === rowId);
    if (!row) {
      return;
    }
    if (overridePath === undefined) {
      const { overridePath: _clearedPath, overrideValue: _clearedValue, ...rest } = row;
      upsertSessionLockRow(rest);
    } else {
      upsertSessionLockRow({ ...row, overridePath });
    }
    persistCompileLock(row, {
      locked: row.locked,
      overridePath,
      overrideValue: overridePath === undefined ? undefined : row.overrideValue,
    });
  };
  const handleFacultyCompileOverrideValueChange = (rowId: string, overrideValue: unknown): void => {
    const row = facultyCompileLockRows.find((candidate) => candidate.rowId === rowId);
    if (!row) {
      return;
    }
    if (overrideValue === undefined) {
      const { overrideValue: _clearedValue, ...rest } = row;
      upsertSessionLockRow(rest);
    } else {
      upsertSessionLockRow({ ...row, overrideValue });
    }
    persistCompileLock(row, { locked: row.locked, overridePath: row.overridePath, overrideValue });
  };
  const compileEdges = sceneGenerationPipelineQueue
    ? buildCompileEdges(sceneGenerationPipelineQueue, compileEdgesFromEvidence)
    : [];
  return { facultyCompileLockRows, handleFacultyCompileLockChange, handleFacultyCompileOverrideChange, handleFacultyCompileOverrideValueChange, compileEdges };
}

export function ProposedVsAcceptedList({ rows }: { rows: readonly FacultyCompileLockRow[] }): ReactElement {
  return (
    <ul aria-label="proposedVsAccepted">
      {rows.map((row) => (
        <li key={row.rowId}>
          {`${row.compileSubject}: llmProposed ${row.llmProposed ?? row.compileSubject} vs facultyAccepted ${row.facultyAccepted ?? (row.locked ? "accepted" : "proposed")}`}
        </li>
      ))}
    </ul>
  );
}

function staleReasonText(reason: FacultyCompileLockStaleReason): string {
  if (reason === "case_text_changed") {
    return "case text changed";
  }
  if (reason === "built_file_changed") {
    return "built file changed";
  }
  return "locked before case changes were tracked";
}

/** antd Table columns for the faculty compile/materialization lock table. */
export function buildFacultyCompileLockColumns({
  onFacultyCompileLockChange,
  onFacultyCompileOverrideChange,
  onFacultyCompileOverrideValueChange,
}: {
  onFacultyCompileLockChange?: ((rowId: string, locked: boolean) => void) | undefined;
  onFacultyCompileOverrideChange?: ((rowId: string, overridePath: FacultyCompileOverridePath | undefined) => void) | undefined;
  onFacultyCompileOverrideValueChange?: ((rowId: string, overrideValue: unknown) => void) | undefined;
}): TableColumnsType<FacultyCompileLockRow> {
  return [
    {
      title: "Kind",
      dataIndex: "kind",
      key: "kind",
      render: (kind: FacultyCompileLockRow["kind"]) => <Tag color={kind === "actor" ? "cyan" : "purple"}>{kind}</Tag>,
    },
    { title: "Compile/materialization subject", dataIndex: "compileSubject", key: "compileSubject" },
    {
      title: "llmProposed",
      dataIndex: "llmProposed",
      key: "llmProposed",
      render: (llmProposed: string | undefined, row: FacultyCompileLockRow) => (
        <Typography.Text>{llmProposed ?? row.compileSubject}</Typography.Text>
      ),
    },
    {
      title: "facultyAccepted",
      dataIndex: "facultyAccepted",
      key: "facultyAccepted",
      render: (facultyAccepted: string | undefined, row: FacultyCompileLockRow) => (
        <Typography.Text>{facultyAccepted ?? (row.locked ? "accepted" : "proposed")}</Typography.Text>
      ),
    },
    {
      title: "Stale",
      dataIndex: "stale",
      key: "stale",
      render: (stale: boolean, row: FacultyCompileLockRow) =>
        !stale ? (
          <Typography.Text type="secondary">current</Typography.Text>
        ) : row.staleReason === undefined ? (
          <Tag color="red">stale</Tag>
        ) : (
          <Space orientation="vertical" size={2}>
            <Tag color="red">out of date</Tag>
            <Typography.Text type="danger">{staleReasonText(row.staleReason)}</Typography.Text>
          </Space>
        ),
    },
    {
      title: "Content hash",
      dataIndex: "contentHash",
      key: "contentHash",
      render: (contentHash: string | undefined) =>
        contentHash === undefined ? (
          <Typography.Text type="secondary">—</Typography.Text>
        ) : (
          <Typography.Text code>{contentHash}</Typography.Text>
        ),
    },
    {
      title: "Lock",
      dataIndex: "locked",
      key: "locked",
      render: (locked: boolean, row: FacultyCompileLockRow) => (
        <Switch
          checked={locked}
          disabled={!onFacultyCompileLockChange}
          aria-label={`Lock ${row.compileSubject}`}
          onChange={(checked) => onFacultyCompileLockChange?.(row.rowId, checked)}
        />
      ),
    },
    {
      title: "Override",
      dataIndex: "overridePath",
      key: "overridePath",
      render: (overridePath: FacultyCompileOverridePath | undefined, row: FacultyCompileLockRow) => (
        <Space orientation="vertical" size={4} style={{ width: "100%" }}>
          <Select<FacultyCompileOverridePath>
            aria-label={`Override path for ${row.compileSubject}`}
            placeholder="No override"
            allowClear
            showSearch={false}
            virtual={false}
            disabled={!onFacultyCompileOverrideChange}
            options={FACULTY_COMPILE_OVERRIDE_PATHS.map((path) => ({ value: path, label: path }))}
            value={overridePath ?? null}
            onChange={(value) => onFacultyCompileOverrideChange?.(row.rowId, value)}
          />
          {overridePath !== undefined ? (
            onFacultyCompileOverrideValueChange ? (
              <Input
                aria-label={`Override value for ${row.compileSubject}`}
                placeholder="Phenotype value"
                allowClear
                value={row.overrideValue === undefined ? "" : String(row.overrideValue)}
                onChange={(event) =>
                  onFacultyCompileOverrideValueChange(
                    row.rowId,
                    event.currentTarget.value === "" ? undefined : event.currentTarget.value,
                  )
                }
              />
            ) : row.overrideValue === undefined ? null : (
              <Typography.Text type="secondary">{String(row.overrideValue)}</Typography.Text>
            )
          ) : null}
        </Space>
      ),
    },
  ];
}
