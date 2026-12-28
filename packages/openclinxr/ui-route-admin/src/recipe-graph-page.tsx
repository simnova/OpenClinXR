import type {
  RecipeGraph,
  RecipeNode,
  RecipeParamDryRunResponse,
  RecipeParamWriteResponse,
  RecipeRunStartResponse,
  RecipeRunStatusResponse,
  RecipeScenarioSummary,
} from "@openclinxr/factory-station-core/recipe-graph";
import {
  Background,
  Controls,
  type Edge as FlowEdge,
  type Node as FlowNode,
  MiniMap,
  ReactFlow,
  type ReactFlowInstance,
  useReactFlow,
  useStore,
  useStoreApi,
} from "@xyflow/react";
import { Button, Drawer, Empty, Modal, message, Popover, Select, Skeleton, Space, Spin, Tag, Typography } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import {
  FALLBACK_NODE_HEIGHT,
  FALLBACK_NODE_WIDTH,
  layoutDepth,
  layoutGraph,
  layoutMeasured,
  type MeasuredSize,
} from "./recipe-graph-layout.js";
import { fitRecipeNode } from "./recipe-graph-navigation.js";
import {
  edgeSeedByInput,
  formatRecipeValue,
  OUTPUT_KIND_COLORS,
  type RecipeFlowNode,
  type RecipeFlowNodeData,
  RecipeGroupView,
  type RecipeNodeRunInfo,
  RecipeNodeView,
  upstreamNameMap,
} from "./recipe-graph-node.js";

export { layoutDepth, layoutGraph };

const nodeTypes = { recipeNode: RecipeNodeView, recipeGroup: RecipeGroupView };

const TERMINAL_RUN_STATUSES = new Set(["ok", "error", "done", "failed", "succeeded", "cancelled"]);

type HistoryWrite = { nodeId: string; dest: string; before: unknown; after: unknown };

type PendingWrite = {
  nodeId: string;
  dest: string;
  value: unknown;
  dryRun: RecipeParamDryRunResponse;
  resolve: () => void;
};

type RunNodeInfo = RecipeNodeRunInfo;

type PreservedFlowState = {
  positions: Map<string, { x: number; y: number }>;
  viewport: ReturnType<ReactFlowInstance["getViewport"]>;
};

function isTerminalRunStatus(status: string): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

function nodeIdSignature(graph: RecipeGraph): string {
  return graph.nodes.map((node) => node.nodeId).sort().join("\u0000");
}

export function capturePreservedFlowState(
  current: RecipeGraph | null,
  next: RecipeGraph,
  instance: Pick<ReactFlowInstance, "getNodes" | "getViewport"> | null,
): PreservedFlowState | null {
  if (current === null || instance === null || nodeIdSignature(current) !== nodeIdSignature(next)) return null;
  return {
    positions: new Map(instance.getNodes().map((node) => [node.id, { ...node.position }])),
    viewport: instance.getViewport(),
  };
}

export function restorePreservedViewport(
  instance: Pick<ReactFlowInstance, "setViewport">,
  viewport: PreservedFlowState["viewport"],
): void {
  void instance.setViewport(viewport, { duration: 0 });
}

function PortLegend({ className }: { className?: string }): React.ReactElement {
  return (
    <span className={className} role="note" aria-label="Port type legend" style={{ alignItems: "center", gap: 7, fontSize: 11 }}>
      {Object.entries(OUTPUT_KIND_COLORS).map(([kind, color]) => (
        <span key={kind} style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
          <span aria-hidden="true" style={{ width: 9, height: 9, borderRadius: "50%", background: color }} />{kind}
        </span>
      ))}
    </span>
  );
}

/**
 * Re-run the measured layout whenever React Flow reports changed node
 * dimensions (stills load, disclosures open), then fit the view once.
 */
function MeasuredRefine({
  graphKey,
  onMeasured,
}: {
  graphKey: string;
  onMeasured: (sizes: Map<string, MeasuredSize>) => void;
}): null {
  const { fitView, getViewport, setViewport } = useReactFlow();
  const storeApi = useStoreApi();
  const signature = useStore((state) => {
    const parts: string[] = [];
    let missing = 0;
    for (const node of state.nodeLookup.values()) {
      if (node.type !== "recipeNode") continue;
      if (!(node.measured?.height ?? 0) || !(node.measured?.width ?? 0)) missing += 1;
      parts.push(`${node.id}:${Math.round(node.measured?.width ?? 0)}x${Math.round(node.measured?.height ?? 0)}`);
    }
    return parts.length === 0 || missing > 0 ? "pending" : parts.join("|");
  });
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    if (signature === "pending") return undefined;
    const timer = setTimeout(() => {
      const sizes = new Map<string, MeasuredSize>();
      for (const node of storeApi.getState().nodeLookup.values()) {
        if (node.type !== "recipeNode") continue;
        sizes.set(node.id, {
          width: node.measured?.width ?? FALLBACK_NODE_WIDTH,
          height: node.measured?.height ?? FALLBACK_NODE_HEIGHT,
        });
      }
      onMeasured(sizes);
      if (fitted.current !== graphKey) {
        fitted.current = graphKey;
        setTimeout(() => {
          void fitView({ padding: 0.06, maxZoom: 1, duration: 250 }).then(() => {
            const viewport = getViewport();
            if (viewport.zoom >= 0.6) return;
            const first = [...storeApi.getState().nodeLookup.values()]
              .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x)[0];
            if (first === undefined) return;
            void setViewport({ x: 24 - first.position.x * 0.6, y: 24 - first.position.y * 0.6, zoom: 0.6 }, { duration: 180 });
          });
        }, 80);
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [signature, graphKey, storeApi, onMeasured, fitView, getViewport, setViewport]);
  return null;
}

/** Still/file fallback for nodes with no existing output: shipped-seed input first, then the stem's shipped artifact. */
export function fallbackPreviewFor(
  node: RecipeNode,
  graph: RecipeGraph,
): { path: string; kind: "glb" | "image"; label: string } | null {
  const hasOwn = node.outputs.some(
    (output) =>
      output.exists &&
      (output.kind === "glb" || output.kind === "image" || output.preview !== undefined),
  );
  if (hasOwn) return null;
  const seeds = edgeSeedByInput(node.nodeId, graph.edges);
  for (const param of node.params) {
    const seed = seeds[param.dest];
    if (seed !== undefined && typeof param.value === "string" && param.value.length > 0) {
      const path = param.value as string;
      return {
        path,
        kind: /\.glb$/i.test(path) ? "glb" : "image",
        label: `seed: ${seed} input`,
      };
    }
  }
  const stem = node.actorId ?? node.stem;
  if (stem !== undefined) {
    for (const other of graph.nodes) {
      if ((other.actorId ?? other.stem) !== stem) continue;
      const shipped = other.outputs.find(
        (output) => output.name === "shipped" && output.exists && (output.kind === "glb" || output.kind === "image"),
      );
      if (shipped !== undefined) {
        return { path: shipped.resolvedPath, kind: shipped.kind === "glb" ? "glb" : "image", label: "shipped seed" };
      }
    }
  }
  return null;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    // Surface the server's plain reason (e.g. a stale-version refusal) so
    // the operator reads what to do, not just a status code.
    const body: unknown = await response.json().catch(() => undefined);
    const serverMessage =
      body !== null && typeof body === "object" ? (body as Record<string, unknown>)["error"] : undefined;
    throw new Error(
      typeof serverMessage === "string" && serverMessage.length > 0 ? serverMessage : `request failed: ${url} (${response.status})`,
    );
  }
  return (await response.json()) as T;
}

function upstreamKindsFor(nodeId: string, graph: RecipeGraph): RecipeFlowNodeData["inputKinds"] {
  const nodesById = new Map(graph.nodes.map((node) => [node.nodeId, node]));
  const kinds: RecipeFlowNodeData["inputKinds"] = {};
  for (const edge of graph.edges) {
    if (edge.to !== nodeId) continue;
    const upstream = nodesById.get(edge.from);
    const output = upstream?.outputs.find((candidate) => candidate.name === edge.fromOutput);
    kinds[edge.toInput] = output?.kind ?? "other";
  }
  return kinds;
}

function DiffPreview({ unified }: { unified: string }): React.ReactElement {
  const occurrences = new Map<string, number>();
  const lines = unified.split("\n").map((line) => {
    const occurrence = (occurrences.get(line) ?? 0) + 1;
    occurrences.set(line, occurrence);
    return { key: `${line}:${occurrence}`, line };
  });
  return (
    <pre data-testid="param-write-diff" style={{ maxHeight: 360, overflow: "auto", padding: 12, borderRadius: 6, background: "#111827", color: "#e5e7eb", fontSize: 12, whiteSpace: "pre-wrap" }}>
      {lines.map(({ key, line }) => {
        const color = line.startsWith("+") && !line.startsWith("+++")
          ? "#86efac"
          : line.startsWith("-") && !line.startsWith("---")
            ? "#fca5a5"
            : "inherit";
        return <span key={key} style={{ color }}>{line}{"\n"}</span>;
      })}
    </pre>
  );
}

export function RecipeScenarioPickerRoute(): React.ReactElement {
  const [scenarios, setScenarios] = useState<RecipeScenarioSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchJson<RecipeScenarioSummary[]>("/api/recipe/scenarios")
      .then((rows) => {
        if (!cancelled) setScenarios(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (error !== null) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={4} title="Recipe graph" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          Recipe graph
        </Typography.Title>
        <Empty description={`Recipe server unreachable: ${error}. Run pnpm recipe:server alongside pnpm recipe:ui.`} />
      </section>
    );
  }

  if (scenarios === null) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={4} title="Recipe graph" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          Recipe graph
        </Typography.Title>
        <Spin aria-label="loading scenarios" />
      </section>
    );
  }

  if (scenarios.length === 0) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={4} title="Recipe graph" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          Recipe graph
        </Typography.Title>
        <Empty description="No scenarios served. Run pnpm recipe:server alongside pnpm recipe:ui." />
      </section>
    );
  }

  return (
    <section aria-label="Recipe graph">
      <Typography.Title level={4} title="Recipe graph" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
        Recipe graph
      </Typography.Title>
      <ul>
        {scenarios.map((scenario) => (
          <li key={scenario.scenarioId}>
            <Link to={`/recipe/${scenario.scenarioId}`}>{scenario.title}</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function RecipeGraphDetail({
  scenarioId,
  pollIntervalMs = 1000,
}: {
  scenarioId: string;
  pollIntervalMs?: number;
}): React.ReactElement {
  const [graph, setGraph] = useState<RecipeGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [writeError, setWriteError] = useState<string | null>(null);
  const [savingNodeId, setSavingNodeId] = useState<string | null>(null);
  const [pendingWrite, setPendingWrite] = useState<PendingWrite | null>(null);
  const [undoStack, setUndoStack] = useState<HistoryWrite[]>([]);
  const [redoStack, setRedoStack] = useState<HistoryWrite[]>([]);
  const [runId, setRunId] = useState<string | null>(null);
  const [runStatus, setRunStatus] = useState<string | null>(null);
  const [runNodes, setRunNodes] = useState<Record<string, RunNodeInfo>>({});
  const [runOrder, setRunOrder] = useState<string[]>([]);
  const [runStarting, setRunStarting] = useState(false);
  const [runSummaryVisible, setRunSummaryVisible] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerWidth, setDrawerWidth] = useState(560);
  const [openLogNodeId, setOpenLogNodeId] = useState<string | null>(null);
  const [focusMode, setFocusMode] = useState(true);
  const [focusLeft, setFocusLeft] = useState(0);
  const [cacheBuster, setCacheBuster] = useState("");
  const [measured, setMeasured] = useState<Map<string, MeasuredSize> | null>(null);
  const [flowInstance, setFlowInstance] = useState<ReactFlowInstance | null>(null);
  const [flashNodeId, setFlashNodeId] = useState<string | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const searchRef = useRef<HTMLDivElement | null>(null);
  const confirmingWrite = useRef(false);
  const graphRef = useRef<RecipeGraph | null>(null);
  const flowInstanceRef = useRef<ReactFlowInstance | null>(null);
  const preservedFlowRef = useRef<PreservedFlowState | null>(null);
  const pendingViewportRef = useRef<PreservedFlowState["viewport"] | null>(null);

  const replaceGraph = useCallback((next: RecipeGraph): void => {
    const preserved = capturePreservedFlowState(graphRef.current, next, flowInstanceRef.current);
    preservedFlowRef.current = preserved;
    pendingViewportRef.current = preserved?.viewport ?? null;
    if (preserved === null) setMeasured(null);
    graphRef.current = next;
    setGraph(next);
    setError(null);
  }, []);

  const rememberNodePositions = useCallback((): void => {
    const instance = flowInstanceRef.current;
    if (instance === null || graphRef.current === null) return;
    preservedFlowRef.current = {
      positions: new Map(instance.getNodes().map((node) => [node.id, { ...node.position }])),
      viewport: instance.getViewport(),
    };
  }, []);

  const loadGraph = useCallback(async () => {
    try {
      const next = await fetchJson<RecipeGraph>(`/api/recipe/${scenarioId}/graph`);
      replaceGraph(next);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [scenarioId, replaceGraph]);

  useEffect(() => {
    void loadGraph();
  }, [loadGraph]);

  useEffect(() => {
    if (runId === null) return;
    let cancelled = false;
    const poll = async (): Promise<void> => {
      try {
        const body = await fetchJson<RecipeRunStatusResponse>(`/api/recipe/${scenarioId}/run/${runId}`);
        if (cancelled) return;
        setRunStatus(body.status);
        const next: Record<string, RunNodeInfo> = {};
        for (const node of body.nodes) {
          const extended = node as typeof node & { startedAt?: string; endedAt?: string };
          next[node.nodeId] = {
            status: node.status,
            ...(node.exitCode === undefined ? {} : { exitCode: node.exitCode }),
            ...(node.logTail === undefined ? {} : { logTail: node.logTail }),
            ...(extended.startedAt === undefined ? {} : { startedAt: extended.startedAt }),
            ...(extended.endedAt === undefined ? {} : { endedAt: extended.endedAt }),
          };
        }
        setRunNodes(next);
        setRunOrder((current) => {
          const polled = body.nodes.map((node) => node.nodeId);
          return [...current, ...polled.filter((nodeId) => !current.includes(nodeId))];
        });
        if (isTerminalRunStatus(body.status)) {
          setRunId(null);
          setOpenLogNodeId(null);
          setCacheBuster(runId);
          await loadGraph();
        }
      } catch {
        // Keep polling: the recipe server may restart mid-run.
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), pollIntervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [runId, scenarioId, pollIntervalMs, loadGraph]);

  const writeParam = useCallback(async (nodeId: string, dest: string, value: unknown): Promise<RecipeParamWriteResponse> => {
    const body = await fetchJson<RecipeParamWriteResponse>(`/api/recipe/${scenarioId}/param`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        nodeId,
        dest,
        value,
        ...(graphRef.current?.scenarioIdentity !== undefined ? { baseIdentity: graphRef.current.scenarioIdentity } : {}),
      }),
    });
    replaceGraph(body.graph);
    return body;
  }, [scenarioId, replaceGraph]);

  const announceWrite = useCallback((notice: string): void => {
    setWriteError(null);
    try {
      message.success({ content: notice, duration: 3 });
    } catch {
      // jsdom-safe: successful writes intentionally have no permanent inline notice.
    }
  }, []);

  /** F1: lock/unlock a saved-case pick. The server refuses a stale write with a plain reason. */
  const handleToggleKeep = useCallback(async (nodeId: string, dest: string, kept: boolean): Promise<void> => {
    setSavingNodeId(nodeId);
    try {
      const body = await fetchJson<RecipeParamWriteResponse>(`/api/recipe/${scenarioId}/param`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          nodeId,
          dest,
          kept,
          ...(graphRef.current?.scenarioIdentity !== undefined ? { baseIdentity: graphRef.current.scenarioIdentity } : {}),
        }),
      });
      replaceGraph(body.graph);
      announceWrite(kept ? `Kept ${dest}` : `Unkept ${dest}`);
    } catch (err: unknown) {
      setWriteError(`Write failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingNodeId(null);
    }
  }, [scenarioId, replaceGraph, announceWrite]);

  const handleSaveParam = useCallback(async (nodeId: string, dest: string, value: unknown): Promise<void> => {
    setSavingNodeId(nodeId);
    try {
      const dryRun = await fetchJson<RecipeParamDryRunResponse>(`/api/recipe/${scenarioId}/param`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          nodeId,
          dest,
          value,
          dryRun: true,
          ...(graphRef.current?.scenarioIdentity !== undefined ? { baseIdentity: graphRef.current.scenarioIdentity } : {}),
        }),
      });
      if ((dryRun as { dryRun?: unknown }).dryRun !== true) {
        // An older recipe server ignores dryRun and writes; never show a confirm for a write that already happened.
        throw new Error("the recipe server did not return a dry run (restart pnpm recipe:server); the value may already be written");
      }
      setSavingNodeId(null);
      await new Promise<void>((resolve) => {
        setPendingWrite({ nodeId, dest, value, dryRun, resolve });
      });
    } catch (err: unknown) {
      setWriteError(`Could not prepare change: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSavingNodeId(null);
    }
  }, [scenarioId]);

  const cancelPendingWrite = useCallback((): void => {
    pendingWrite?.resolve();
    setPendingWrite(null);
  }, [pendingWrite]);

  const confirmPendingWrite = useCallback(async (): Promise<void> => {
    if (pendingWrite === null || confirmingWrite.current) return;
    confirmingWrite.current = true;
    const current = pendingWrite;
    setSavingNodeId(current.nodeId);
    try {
      const body = await writeParam(current.nodeId, current.dest, current.value);
      setUndoStack((stack) => [...stack, { nodeId: current.nodeId, dest: current.dest, before: current.dryRun.before, after: current.dryRun.after }]);
      setRedoStack([]);
      announceWrite(`wrote ${body.wrote.file}`);
    } catch (err: unknown) {
      setWriteError(`Write failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      current.resolve();
      setPendingWrite(null);
      setSavingNodeId(null);
      confirmingWrite.current = false;
    }
  }, [pendingWrite, writeParam, announceWrite]);

  const undo = useCallback(async (): Promise<void> => {
    const operation = undoStack.at(-1);
    if (operation === undefined) return;
    setSavingNodeId(operation.nodeId);
    try {
      await writeParam(operation.nodeId, operation.dest, operation.before);
      setUndoStack((stack) => stack.slice(0, -1));
      setRedoStack((stack) => [...stack, operation]);
      announceWrite(`Undid ${operation.dest}`);
    } finally {
      setSavingNodeId(null);
    }
  }, [undoStack, writeParam, announceWrite]);

  const redo = useCallback(async (): Promise<void> => {
    const operation = redoStack.at(-1);
    if (operation === undefined) return;
    setSavingNodeId(operation.nodeId);
    try {
      await writeParam(operation.nodeId, operation.dest, operation.after);
      setRedoStack((stack) => stack.slice(0, -1));
      setUndoStack((stack) => [...stack, operation]);
      announceWrite(`Redid ${operation.dest}`);
    } finally {
      setSavingNodeId(null);
    }
  }, [redoStack, writeParam, announceWrite]);

  const handleRunFromHere = useCallback(
    async (nodeId: string): Promise<void> => {
      setRunStarting(true);
      try {
        const body = await fetchJson<RecipeRunStartResponse>(`/api/recipe/${scenarioId}/run`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ nodeId }),
        });
        setRunNodes({ [nodeId]: { status: "running", startedAt: new Date().toISOString() } });
        setRunOrder(body.order.length > 0 ? body.order : [nodeId]);
        setRunStatus("running");
        setRunSummaryVisible(true);
        setRunId(body.runId);
      } finally {
        setRunStarting(false);
      }
    },
    [scenarioId],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (pendingWrite !== null && event.key === "Enter") {
        event.preventDefault();
        void confirmPendingWrite();
        return;
      }
      const target = event.target as HTMLElement | null;
      const isTyping = target?.matches("input, textarea, [contenteditable='true']") ?? false;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        searchRef.current?.querySelector<HTMLInputElement>("input")?.focus();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) void redo();
        else void undo();
        return;
      }
      if (isTyping || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key.toLowerCase() === "f") {
        event.preventDefault();
        void flowInstance?.fitView({ padding: 0.12, duration: 250 });
      } else if (event.key === "?") {
        event.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [pendingWrite, confirmPendingWrite, undo, redo, flowInstance]);

  const searchOptions = useMemo(() => {
    if (graph === null) return [];
    return graph.nodes.flatMap((node) => [
      { value: `${node.nodeId}:node`, nodeId: node.nodeId, label: node.title },
      ...node.params.map((param) => ({ value: `${node.nodeId}:param:${param.dest}`, nodeId: node.nodeId, label: `${node.title} — ${param.dest}` })),
    ]);
  }, [graph]);

  const flashTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
  }, []);

  const navigateToNode = useCallback((nodeId: string): void => {
    if (flowInstance === null || graph === null) return;
    fitRecipeNode(flowInstance, nodeId, graph.edges);
    setFlashNodeId(nodeId);
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = null;
      setFlashNodeId((current) => current === nodeId ? null : current);
    }, 900);
  }, [flowInstance, graph]);

  const zoomToNode = useCallback((optionValue: string): void => {
    const result = searchOptions.find((option) => option.value === optionValue);
    if (result === undefined) return;
    navigateToNode(result.nodeId);
  }, [navigateToNode, searchOptions]);

  const sectionRef = useRef<HTMLElement | null>(null);
  const [sectionHeight, setSectionHeight] = useState<number>(() =>
    typeof window === "undefined" ? 800 : Math.max(560, window.innerHeight - 24),
  );
  useEffect(() => {
    const update = (): void => {
      const top = sectionRef.current?.getBoundingClientRect().top ?? 0;
      setSectionHeight(Math.max(560, window.innerHeight - top - 16));
      const content = sectionRef.current?.closest(".admin-content") as HTMLElement | null;
      const parent = sectionRef.current?.offsetParent as HTMLElement | null;
      setFocusLeft(content?.getBoundingClientRect().left ?? parent?.getBoundingClientRect().left ?? 0);
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);

  const beginDrawerResize = useCallback((event: React.PointerEvent<HTMLElement>): void => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = drawerWidth;
    const move = (moveEvent: PointerEvent): void => {
      setDrawerWidth(Math.min(900, Math.max(360, startWidth + startX - moveEvent.clientX)));
    };
    const stop = (): void => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  }, [drawerWidth]);

  const handleMeasured = useCallback((sizes: Map<string, MeasuredSize>) => {
    setMeasured(sizes);
  }, []);

  const { nodes: layoutNodes, edges: layoutEdges } = useMemo(
    () =>
      graph === null
        ? { nodes: [] as FlowNode[], edges: [] as FlowEdge[] }
        : measured === null
          ? layoutGraph(graph)
          : layoutMeasured(graph, measured),
    [graph, measured],
  );

  useEffect(() => {
    const viewport = pendingViewportRef.current;
    if (graph === null || flowInstance === null || viewport === null) return;
    pendingViewportRef.current = null;
    restorePreservedViewport(flowInstance, viewport);
  }, [graph, flowInstance]);

  const flowEdges: FlowEdge[] = useMemo(
    () =>
      layoutEdges.map((edge) => {
        const targetRunning = runNodes[edge.target]?.status === "running";
        const fromOutput = graph?.edges.find((candidate) => candidate.edgeId === edge.id)?.fromOutput;
        return {
          ...edge,
          animated: targetRunning,
          label: fromOutput,
          className: "rg-edge",
        };
      }),
    [layoutEdges, runNodes, graph],
  );

  const flowNodes: FlowNode[] = useMemo(() => {
    if (graph === null) return [];
    const byId = new Map(graph.nodes.map((node) => [node.nodeId, node]));
    return layoutNodes.map((flowNode) => {
      const preservedPosition = preservedFlowRef.current?.positions.get(flowNode.id);
      const positionedFlowNode = preservedPosition === undefined ? flowNode : { ...flowNode, position: preservedPosition };
      if (flowNode.type !== "recipeNode") {
        const groupWidth = (flowNode.data as { width?: number }).width;
        return groupWidth === undefined ? positionedFlowNode : { ...positionedFlowNode, measured: { width: groupWidth, height: 28 } };
      }
      const recipeNode = byId.get(flowNode.id);
      if (recipeNode === undefined) return flowNode;
      const recipeFlowNode: RecipeFlowNode = {
        id: flowNode.id,
        type: "recipeNode",
        position: positionedFlowNode.position,
        ...(measured?.get(flowNode.id) === undefined ? {} : { measured: measured.get(flowNode.id) as MeasuredSize }),
        data: {
          node: recipeNode,
          upstreamNames: upstreamNameMap(recipeNode.nodeId, graph.nodes, graph.edges),
          edgeSeedByInput: edgeSeedByInput(recipeNode.nodeId, graph.edges),
          fallbackPreview: fallbackPreviewFor(recipeNode, graph),
          inputKinds: upstreamKindsFor(recipeNode.nodeId, graph),
          ...(runNodes[flowNode.id] === undefined ? {} : { runInfo: runNodes[flowNode.id] }),
          ...(flashNodeId === flowNode.id ? { flash: true } : {}),
          cacheBuster,
          saving: savingNodeId === flowNode.id,
          onSaveParam: handleSaveParam,
          onToggleKeepParam: handleToggleKeep,
          onRunFromHere: (nodeId: string) => void handleRunFromHere(nodeId),
          runStarting,
          openLog: openLogNodeId === flowNode.id,
          onLogOpenChange: (nodeId: string, open: boolean) => setOpenLogNodeId(open ? nodeId : (current) => current === nodeId ? null : current),
        } satisfies RecipeFlowNodeData,
      };
      return recipeFlowNode;
    });
  }, [graph, layoutNodes, measured, runNodes, flashNodeId, cacheBuster, savingNodeId, handleSaveParam, handleToggleKeep, handleRunFromHere, runStarting, openLogNodeId]);

  if (error !== null) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={4} title="Recipe graph" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          Recipe graph
        </Typography.Title>
        <Empty
          description={
            <Space direction="vertical">
              <span>{`Recipe server unreachable: ${error}. Run pnpm recipe:server alongside pnpm recipe:ui.`}</span>
              <Button
                type="primary"
                onClick={() => {
                  setError(null);
                  setGraph(null);
                  void loadGraph();
                }}
              >
                Retry
              </Button>
            </Space>
          }
        />
      </section>
    );
  }

  if (graph === null) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={4} title="Recipe graph" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          Recipe graph
        </Typography.Title>
        <div role="status" aria-label="loading recipe graph" style={{ maxWidth: 920 }}>
          <Typography.Paragraph type="secondary">Compiling the recipe graph usually takes 6–20 seconds.</Typography.Paragraph>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(220px, 1fr))", gap: 24 }}>
            {[0, 1, 2].map((key) => (
              <div key={key} style={{ padding: 16, border: "1px solid #d9d9d9", borderRadius: 8 }}>
                <Skeleton active title={{ width: "55%" }} paragraph={{ rows: 5 }} />
              </div>
            ))}
          </div>
        </div>
      </section>
    );
  }

  if (graph.nodes.length === 0) {
    return (
      <section aria-label="Recipe graph">
        <Typography.Title level={4}>Recipe graph: {graph.scenarioId}</Typography.Title>
        <Empty description="This scenario compiled successfully, but it has no recipe nodes yet." />
      </section>
    );
  }

  return (
    <section
      ref={sectionRef}
      aria-label="Recipe graph"
      data-testid="recipe-focus-panel"
      data-focus-mode={focusMode ? "on" : "off"}
      style={focusMode
        ? { position: "fixed", top: 0, right: 0, bottom: 0, left: focusLeft, height: "100vh", boxSizing: "border-box", minHeight: 560, display: "flex", flexDirection: "column", zIndex: 100, padding: "10px 14px 12px", background: "#f5f7f8" }
        : { height: sectionHeight, minHeight: 560, display: "flex", flexDirection: "column" }}
    >
      <style>{`
        .rg-edge .react-flow__edge-text { display: none; }
        .rg-edge:hover .react-flow__edge-text { display: block; }
        .recipe-param-edit { opacity: 0; }
        .recipe-param-row:hover .recipe-param-edit,
        .recipe-param-row:focus-within .recipe-param-edit { opacity: 1; }
        .recipe-node :focus-visible,
        .recipe-graph-toolbar :focus-visible,
        .recipe-preview-button:focus-visible { outline: 3px solid #1677ff !important; outline-offset: 2px; }
        .recipe-view-segmented .ant-segmented-item-selected { background: #1677ff !important; color: #fff !important; font-weight: 600; }
        .recipe-graph-toolbar { display: flex; flex-wrap: nowrap; align-items: center; gap: 8px; min-width: 0; width: 100%; }
        .recipe-toolbar-title { flex: 1 1 180px; min-width: 120px; }
        .recipe-toolbar-search { flex: 0 1 260px; min-width: 180px; }
        .recipe-toolbar-search .ant-select { width: 100% !important; }
        .recipe-toolbar-legend { display: flex; flex-wrap: nowrap; flex: 0 0 auto; margin-left: auto; }
        .recipe-help-legend { display: none; flex-wrap: wrap; max-width: 280px; margin-top: 10px; }
        @media (max-width: 1279px) {
          .recipe-toolbar-legend { display: none; }
          .recipe-help-legend { display: flex; }
        }
      `}</style>
      <div
        className="recipe-graph-toolbar"
        role="toolbar"
        aria-label="Recipe graph tools"
        style={{ marginBottom: 6, padding: "6px 8px", border: "1px solid #d9d9d9", borderRadius: 8, background: "#fff" }}
      >
        <Typography.Title className="recipe-toolbar-title" level={4} title={`Recipe graph: ${graph.scenarioId}`} style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", margin: 0 }}>
          Recipe graph: {graph.scenarioId}
        </Typography.Title>
        <div ref={searchRef} className="recipe-toolbar-search">
          <Select
            aria-label="Search nodes or parameters"
            showSearch
            allowClear
            placeholder="Search nodes or parameters (⌘K)"
            optionFilterProp="label"
            style={{ width: 260 }}
            options={searchOptions.map(({ value, label }) => ({ value, label }))}
            onSelect={zoomToNode}
          />
        </div>
        <Button aria-label="Fit all nodes" onClick={() => void flowInstance?.fitView({ padding: 0.06, duration: 250 })}>
          Fit all <Typography.Text keyboard>F</Typography.Text>
        </Button>
        <Button aria-label="Undo parameter change" disabled={undoStack.length === 0 || savingNodeId !== null} onClick={() => void undo()}>
          Undo
        </Button>
        <Button aria-label="Redo parameter change" disabled={redoStack.length === 0 || savingNodeId !== null} onClick={() => void redo()}>
          Redo
        </Button>
        <Popover
          open={shortcutsOpen}
          onOpenChange={setShortcutsOpen}
          title="Keyboard shortcuts"
          content={
            <div>
              <dl style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "4px 12px", margin: 0 }}>
                <dt>⌘/Ctrl K</dt><dd style={{ margin: 0 }}>Search</dd>
                <dt>F</dt><dd style={{ margin: 0 }}>Fit all</dd>
                <dt>⌘/Ctrl Z</dt><dd style={{ margin: 0 }}>Undo</dd>
                <dt>⌘/Ctrl ⇧ Z</dt><dd style={{ margin: 0 }}>Redo</dd>
                <dt>?</dt><dd style={{ margin: 0 }}>This help</dd>
              </dl>
              <PortLegend className="recipe-help-legend" />
            </div>
          }
          trigger="click"
        >
          <Button aria-label="Show keyboard shortcuts">?</Button>
        </Popover>
        <Button size="small" onClick={() => setFocusMode((current) => !current)}>
          {focusMode ? "Exit focus" : "Enter focus"}
        </Button>
        <PortLegend className="recipe-toolbar-legend" />
      </div>
      {writeError !== null && (
        <div role="alert" data-testid="param-write-error">
          {writeError}
        </div>
      )}
      {runStatus !== null && runSummaryVisible && (
        <div data-testid="run-summary-bar" style={{ display: "flex", alignItems: "center", flexWrap: "nowrap", gap: 6, height: 36, minHeight: 36, overflowX: "auto", overflowY: "hidden", marginBottom: 6, padding: "5px 8px", boxSizing: "border-box", border: "1px solid #d9d9d9", borderRadius: 6, background: "#fff" }}>
          <Tag color={runStatus === "ok" ? "green" : runStatus === "running" ? "blue" : "red"}>run {runStatus}</Tag>
          {runOrder.map((nodeId) => {
            const info = runNodes[nodeId];
            if (info === undefined) return null;
            const failed = info.status === "failed" || info.status === "error";
            const color = failed ? "#cf1322" : info.status === "ok" || info.status === "done" || info.status === "succeeded" ? "#389e0d" : info.status === "skipped" ? "#8c8c8c" : "#1677ff";
            const firstLine = failed ? info.logTail?.split("\n").find((line) => line.trim() !== "") : undefined;
            const title = graph.nodes.find((node) => node.nodeId === nodeId)?.title ?? nodeId;
            const fullLabel = `${title} · ${info.status}${firstLine === undefined ? "" : ` · ${firstLine}`}`;
            return (
              <Button
                key={nodeId}
                size="small"
                aria-label={`Open log for ${nodeId}`}
                title={fullLabel}
                onClick={() => {
                  navigateToNode(nodeId);
                  setOpenLogNodeId(nodeId);
                }}
                style={{ height: 24, maxWidth: failed ? 420 : undefined, flex: "0 0 auto", paddingInline: 8, borderColor: color, color, overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}
              >
                <span style={{ display: "block", overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>{fullLabel}</span>
              </Button>
            );
          })}
          <Button size="small" onClick={() => setDrawerOpen(true)}>
            View run logs
          </Button>
          <Button size="small" type="text" aria-label="Dismiss run summary" onClick={() => setRunSummaryVisible(false)} style={{ flex: "0 0 auto" }}>
            ×
          </Button>
        </div>
      )}
      <div style={{ flex: "1 1 auto", minHeight: 0 }}>
        <ReactFlow
          nodes={flowNodes}
          edges={flowEdges}
          nodeTypes={nodeTypes}
          nodesDraggable
          nodesConnectable={false}
          onNodeDragStop={rememberNodePositions}
          minZoom={0.05}
          maxZoom={1.5}
          onInit={(instance) => {
            flowInstanceRef.current = instance;
            setFlowInstance(instance);
          }}
        >
          <MeasuredRefine graphKey={`${graph.scenarioId}:${nodeIdSignature(graph)}`} onMeasured={handleMeasured} />
          <Background />
          <Controls />
          <MiniMap pannable zoomable ariaLabel="Recipe graph minimap" nodeColor={(node) => (node.type === "recipeGroup" ? "#d6e4ff" : "#4096ff")} nodeStrokeColor="#0958d9" nodeStrokeWidth={3} maskColor="rgba(0, 0, 0, 0.08)" style={{ width: 200, height: 140, border: "1px solid #d9d9d9", borderRadius: 6 }} />
        </ReactFlow>
      </div>
      <Drawer title="Run logs" open={drawerOpen} onClose={() => setDrawerOpen(false)} size={drawerWidth}>
        <button
          type="button"
          aria-label="Resize run log drawer"
          onPointerDown={beginDrawerResize}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") setDrawerWidth((width) => Math.min(900, width + 20));
            if (event.key === "ArrowRight") setDrawerWidth((width) => Math.max(360, width - 20));
          }}
          style={{ position: "absolute", inset: "0 auto 0 0", width: 8, cursor: "ew-resize", background: "transparent", border: 0, padding: 0, zIndex: 2 }}
        />
        {runOrder.map((nodeId) => {
          const info = runNodes[nodeId];
          if (info === undefined) return null;
          return (
          <section key={nodeId} aria-label={`run log ${nodeId}`}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Typography.Text strong title={nodeId}>
                {nodeId} — {info.status}{info.exitCode !== undefined ? ` (exit ${info.exitCode})` : ""}
              </Typography.Text>
              <Button size="small" aria-label={`Copy log for ${nodeId}`} onClick={() => void navigator.clipboard?.writeText(info.logTail ?? "")}>Copy log</Button>
            </div>
            {info.logTail !== undefined && <pre style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12, lineHeight: 1.45, whiteSpace: "pre-wrap", overflowWrap: "anywhere", padding: 10, borderRadius: 6, background: "#f5f5f5" }}>{info.logTail}</pre>}
          </section>
          );
        })}
      </Drawer>
      <Modal
        title="Confirm recipe parameter change"
        open={pendingWrite !== null}
        okText="Confirm write"
        cancelText="Cancel"
        confirmLoading={pendingWrite !== null && savingNodeId !== null}
        onOk={() => void confirmPendingWrite()}
        onCancel={cancelPendingWrite}
        keyboard
        mask={{ closable: false }}
        width={820}
      >
        {pendingWrite !== null && (
          <div>
            <Typography.Paragraph data-testid="param-write-summary" strong style={{ marginBottom: 10 }}>
              {(() => {
                const node = graph.nodes.find((candidate) => candidate.nodeId === pendingWrite.nodeId);
                const actor = node?.actorId ?? node?.stem ?? "scenario";
                const where =
                  pendingWrite.dryRun.kind === "pick"
                    ? "saved as a recipe pick in the case"
                    : pendingWrite.dryRun.kind === "case" && graph.savedCase === true
                      ? "saved to the case"
                      : `writes 1 file (${pendingWrite.dryRun.kind})`;
                return `${actor} · ${node?.title ?? pendingWrite.nodeId} · ${pendingWrite.dest}: ${formatRecipeValue(pendingWrite.dryRun.before)} → ${formatRecipeValue(pendingWrite.dryRun.after)} · ${where}`;
              })()}
            </Typography.Paragraph>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 8, marginBottom: 10 }}>
              <code title={pendingWrite.dryRun.file} style={{ display: "block", flex: "1 1 auto", padding: "8px 10px", borderRadius: 6, background: "#f5f5f5", whiteSpace: "pre-wrap", overflowWrap: "anywhere", userSelect: "text" }}>{pendingWrite.dryRun.file}</code>
              <Button size="small" aria-label="Copy target path" onClick={() => void navigator.clipboard?.writeText(pendingWrite.dryRun.file)}>Copy</Button>
            </div>
            <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>Undo (Ctrl/Cmd+Z) restores the previous value</Typography.Paragraph>
            <DiffPreview unified={pendingWrite.dryRun.unified} />
          </div>
        )}
      </Modal>
    </section>
  );
}

export function RecipeGraphRoute({ pollIntervalMs = 1000 }: { pollIntervalMs?: number }): React.ReactElement {
  const { scenarioId } = useParams();
  if (scenarioId === undefined) {
    return <RecipeScenarioPickerRoute />;
  }
  return <RecipeGraphDetail scenarioId={scenarioId} pollIntervalMs={pollIntervalMs} />;
}
