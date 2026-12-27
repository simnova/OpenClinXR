import type {
  RecipeEdge,
  RecipeNode,
  RecipeParamView,
} from "@openclinxr/factory-station-core/recipe-graph";
import { Handle, type Node, type NodeProps, Position } from "@xyflow/react";
import { Button, Input, InputNumber, Segmented, Select, Slider, Spin, Switch, Tag, Typography } from "antd";
import { useEffect, useState } from "react";
import { RecipeArtifactViewer, type RecipeStillView, recipeStillUrl } from "./recipe-graph-viewer.js";

type RecipeOutputKind = RecipeNode["outputs"][number]["kind"];

export const OUTPUT_KIND_COLORS: Record<RecipeOutputKind, string> = {
  glb: "#7c3aed",
  dir: "#64748b",
  json: "#0ea5e9",
  image: "#db2777",
  obj: "#ea580c",
  other: "#475569",
};

export type RecipeNodeRunInfo = {
  status: string;
  exitCode?: number;
  logTail?: string;
  startedAt?: string;
  endedAt?: string;
};

export type RecipeFlowNodeData = {
  node: RecipeNode;
  /** toInput dest -> upstream node title, resolved from RecipeEdge list. */
  upstreamNames: Record<string, string>;
  /** toInput dest -> edge seed marker (e.g. "shipped"), when the compiler set one. */
  edgeSeedByInput: Record<string, string>;
  /** Fallback still/file when the node has no existing output of its own. */
  fallbackPreview: { path: string; kind: "glb" | "image"; label: string } | null;
  /** Latest run status for this node, if a run is active. */
  runInfo?: RecipeNodeRunInfo;
  /** toInput dest -> upstream output kind, used for typed input handles. */
  inputKinds: Record<string, RecipeOutputKind>;
  flash?: boolean;
  cacheBuster: string;
  saving: boolean;
  onSaveParam: (nodeId: string, dest: string, value: unknown) => Promise<void>;
  /** F1: lock/unlock a saved-case pick ("Keep this"). */
  onToggleKeepParam?: (nodeId: string, dest: string, kept: boolean) => Promise<void>;
  onRunFromHere: (nodeId: string) => void;
  runStarting: boolean;
  openLog: boolean;
  onLogOpenChange: (nodeId: string, open: boolean) => void;
};

export type RecipeFlowNode = Node<RecipeFlowNodeData, "recipeNode">;
export type RecipeGroupNode = Node<{ label: string; width: number }, "recipeGroup">;

export const FAMILY_COLORS: Record<RecipeNode["family"], string> = {
  actor: "#1677ff",
  room: "#52c41a",
  equipment: "#fa8c16",
};

const ORIGIN_COLORS: Record<string, string> = {
  case: "gold",
  override: "blue",
  recorded: "purple",
  table: "default",
  default: "default",
  bind: "default",
};

const STATUS_COLORS: Record<string, string> = {
  ok: "#52c41a",
  success: "#52c41a",
  done: "#52c41a",
  error: "#ff4d4f",
  failed: "#ff4d4f",
  running: "#1677ff",
  queued: "#faad14",
  pending: "#faad14",
};

const NODE_STATE_PRESENTATION: Record<RecipeNode["state"]["kind"], { color: string; label: string }> = {
  cached: { color: "#389e0d", label: "cached" },
  stale: { color: "#d48806", label: "stale" },
  missing: { color: "#8c8c8c", label: "not built yet" },
  failed: { color: "#cf1322", label: "failed" },
  unavailable: { color: "#8c8c8c", label: "not available yet" },
};

function toolBasename(tool: string): string {
  const parts = tool.split("/");
  return parts[parts.length - 1] ?? tool;
}

export function formatRecipeValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/** Resolution origin for a param: case | override | recorded | table | default | bind. */
function originOf(param: RecipeParamView): string {
  return param.origin;
}

/**
 * F1 plain-words source for a param's effective value, shown on the
 * recipe page. A kept pick reads "Kept"; otherwise its recorded source
 * (AI fill, person set, case-held) or its resolution origin decides.
 */
function sourceLabelOf(param: RecipeParamView): { text: string; color: string } | null {
  if (param.pick?.kept === true) return { text: "Kept", color: "green" };
  if (param.pick?.source === "ai") return { text: "Filled in by AI", color: "purple" };
  if (param.pick?.source === "person") return { text: "You set this", color: "blue" };
  if (param.origin === "case" || param.pick?.source === "case") return { text: "From your case", color: "gold" };
  if (param.origin === "override") return { text: "You set this", color: "blue" };
  return null;
}

function readOnlyReason(param: RecipeParamView): string {
  switch (param.source.from) {
    case "case":
      return `case field ${param.source.pointer}`;
    case "artifact":
      return `upstream artifact ${param.source.ref}`;
    case "output":
      return `own output ${param.source.name}`;
    case "const":
      return "fixed by step";
    case "phenotypeFile":
      return "this person's phenotype file";
    case "stem":
      return "this person's own id";
    case "suppliedConst":
      return "fixed for a saved case's own person";
    case "param":
      return "not editable";
  }
}

function LockGlyph(): React.ReactElement {
  return (
    <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <rect x="2.5" y="5" width="7" height="5.5" rx="1" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M4 5V3.5a2 2 0 0 1 4 0V5" fill="none" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  );
}

function ParamEditor({
  nodeId,
  param,
  saving,
  onSave,
  onCancel,
}: {
  nodeId: string;
  param: RecipeParamView;
  saving: boolean;
  onSave: (nodeId: string, dest: string, value: unknown) => Promise<void>;
  onCancel: () => void;
}): React.ReactElement {
  const [draft, setDraft] = useState<unknown>(param.value);
  const label = `Edit ${param.dest} value`;
  const typedParam = param as RecipeParamView & { min?: number; max?: number; unit?: string };
  const min = typeof typedParam.min === "number" ? typedParam.min : undefined;
  const max = typeof typedParam.max === "number" ? typedParam.max : undefined;
  const unit = typeof typedParam.unit === "string" ? typedParam.unit : undefined;
  const numericDraft = typeof draft === "number" ? draft : null;
  const isColour = typeof draft === "string" && /^#[0-9a-f]{6}$/i.test(draft);

  let control: React.ReactElement;
  if (param.type === "boolean") {
    control = <Switch aria-label={label} checked={draft === true} onChange={(checked) => setDraft(checked)} />;
  } else if (param.choices !== null && param.choices.length > 0) {
    const options = param.choices.map((choice, index) => ({
      value: `${index}:${formatRecipeValue(choice)}`,
      label: formatRecipeValue(choice),
      original: choice,
    }));
    const selected = options.find((option) => Object.is(option.original, draft))?.value;
    control = (
      <Select<string>
        aria-label={label}
        style={{ minWidth: 140, maxWidth: "100%" }}
        value={selected ?? null}
        // Disk-derived lists run long (26 hair styles); type to filter.
        showSearch={options.length > 8}
        optionFilterProp="label"
        options={options.map(({ value, label: optionLabel }) => ({ value, label: optionLabel }))}
        onChange={(next) => setDraft(options.find((option) => option.value === next)?.original)}
      />
    );
  } else if (param.type === "integer" || param.type === "number") {
    control = (
      <span style={{ display: "grid", gridTemplateColumns: min !== undefined && max !== undefined ? "1fr 92px auto" : "1fr auto", gap: 6, alignItems: "center" }}>
        {min !== undefined && max !== undefined && (
          <Slider
            aria-label={`${label} slider`}
            min={min}
            max={max}
            value={numericDraft ?? min}
            onChange={(next) => setDraft(next)}
          />
        )}
        <InputNumber
          aria-label={label}
          style={{ width: "100%" }}
          value={numericDraft}
          {...(min === undefined ? {} : { min })}
          {...(max === undefined ? {} : { max })}
          onChange={(next) => setDraft(next)}
        />
        {unit !== undefined && <Typography.Text type="secondary">{unit}</Typography.Text>}
      </span>
    );
  } else if (isColour) {
    control = (
      <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
        <span aria-hidden="true" style={{ width: 18, height: 18, borderRadius: 4, border: "1px solid #8c8c8c", background: draft as string }} />
        <input
          type="color"
          aria-label={label}
          value={draft as string}
          onChange={(event) => setDraft(event.target.value)}
        />
        <Typography.Text code>{draft as string}</Typography.Text>
      </span>
    );
  } else {
    control = (
      <Input
        aria-label={label}
        value={typeof draft === "string" ? draft : formatRecipeValue(draft)}
        onChange={(event) => setDraft(event.target.value)}
      />
    );
  }

  // nodrag/nopan/nowheel: React Flow otherwise takes the pointer-down as a node
  // drag, so a Select never opens and a slider never moves.
  const unchanged = Object.is(draft, param.value);
  return (
    <span className="nodrag nopan nowheel" style={{ display: "grid", gap: 6 }}>
      {control}{" "}
      <span>
        <Button
          type="primary"
          size="small"
          aria-label={`Save ${param.dest}`}
          loading={saving}
          disabled={unchanged}
          title={unchanged ? "value unchanged" : undefined}
          onClick={() => void onSave(nodeId, param.dest, draft)}
        >
          Save
        </Button>{" "}
        <Button size="small" aria-label={`Cancel editing ${param.dest}`} onClick={onCancel}>
          Cancel
        </Button>
      </span>
    </span>
  );
}

function sortEditableFirst(params: RecipeParamView[]): { visible: RecipeParamView[]; hidden: RecipeParamView[] } {
  const rank = (param: RecipeParamView): number => {
    if (!param.editable) return 99;
    if (param.origin === "case") return 0;
    if (param.origin === "override") return 1;
    if (param.origin === "recorded") return 1;
    return 2;
  };
  const sorted = params.filter((param) => param.editable).sort((a, b) => rank(a) - rank(b));
  const pinned = sorted.filter((param) => rank(param) <= 1);
  const filler = sorted.filter((param) => rank(param) > 1).slice(0, Math.max(0, 6 - pinned.length));
  const visible = [...pinned, ...filler];
  const hidden = [...sorted.filter((param) => !visible.includes(param)), ...params.filter((param) => !param.editable)];
  return { visible, hidden };
}

const rowGrid: React.CSSProperties = {
  display: "grid",
  gridTemplateColumns: "104px minmax(120px, 1fr) auto",
  gap: 6,
  alignItems: "center",
  padding: "2px 0",
  minWidth: 0,
};

const ellipsis: React.CSSProperties = {
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
  minWidth: 0,
};

function ParamRow({
  nodeId,
  param,
  saving,
  onSaveParam,
  onToggleKeepParam,
}: {
  nodeId: string;
  param: RecipeParamView;
  saving: boolean;
  onSaveParam: (nodeId: string, dest: string, value: unknown) => Promise<void>;
  onToggleKeepParam?: ((nodeId: string, dest: string, kept: boolean) => Promise<void>) | undefined;
}): React.ReactElement {
  const [editing, setEditing] = useState(false);
  const origin = originOf(param);
  const sourceLabel = sourceLabelOf(param);
  const valueText = formatRecipeValue(param.value);
  const isObjectValue = typeof param.value === "object" && param.value !== null;

  return (
    <div
      className="recipe-param-row"
      style={{
        ...rowGrid,
        ...(param.origin === "case" ? { background: "#fffbe6", borderRadius: 4 } : {}),
      }}
    >
      <span style={{ ...ellipsis, fontFamily: "monospace", fontSize: 12 }} title={param.help ?? param.dest}>
        <span title={param.dest}>{param.dest}</span>
      </span>
      <span style={{ minWidth: 0, fontSize: 12 }}>
        {editing ? (
          <ParamEditor
            nodeId={nodeId}
            param={param}
            saving={saving}
            onSave={(nid, dest, value) => onSaveParam(nid, dest, value).then(() => setEditing(false))}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <span style={{ display: "flex", gap: 6, alignItems: "center", minWidth: 0 }}>
            <Typography.Text
              style={{
                ...(isObjectValue ? { whiteSpace: "normal", wordBreak: "break-all" } : ellipsis),
                fontSize: 12,
                flex: "1 1 auto",
                ...(param.suppressedBy ? { textDecoration: "line-through", color: "#8c8c8c" } : {}),
              }}
              title={param.suppressedBy ? `${valueText} (not passed: the tool refuses it with ${param.suppressedBy})` : valueText}
            >
              {valueText === "" ? <span style={{ color: "#bfbfbf" }}>—</span> : valueText}
            </Typography.Text>
            {param.editable ? (
              <Button className="recipe-param-edit" size="small" type="link" aria-label={`Edit ${param.dest}`} onClick={() => setEditing(true)}>
                Edit
              </Button>
            ) : (
              <span role="note" title={readOnlyReason(param)} aria-label={`read-only: ${readOnlyReason(param)}`}>
                <LockGlyph /> <Typography.Text type="secondary" style={{ fontSize: 11 }}>locked</Typography.Text>
              </span>
            )}
          </span>
        )}
      </span>
      <span style={{ display: "flex", flexDirection: "column", gap: 2, flexShrink: 0, alignItems: "flex-end" }}>
        <span style={{ display: "flex", gap: 2 }}>
          {param.suppressedBy ? (
            <Tag title={`not passed: the tool refuses it together with ${param.suppressedBy}`} style={{ margin: 0, fontSize: 10, lineHeight: "18px" }}>
              off
            </Tag>
          ) : null}
          {sourceLabel !== null ? (
            <Tag color={sourceLabel.color} style={{ margin: 0, fontSize: 10, lineHeight: "18px" }}>
              {sourceLabel.text}
            </Tag>
          ) : (
            <Tag title={`resolved from ${origin}`} color={ORIGIN_COLORS[origin] ?? "default"} style={{ margin: 0, fontSize: 10, lineHeight: "18px" }}>
              {origin}
            </Tag>
          )}
        </span>
        {param.pick !== undefined && onToggleKeepParam !== undefined ? (
          <span style={{ display: "flex", alignItems: "center", gap: 4, fontSize: 11 }}>
            <Switch
              className="nodrag nopan nowheel"
              aria-label={`Keep this ${param.dest}`}
              size="small"
              checked={param.pick.kept}
              onChange={(checked) => void onToggleKeepParam(nodeId, param.dest, checked)}
            />
            Keep this
          </span>
        ) : null}
      </span>
    </div>
  );
}

/**
 * Cached GLB still thumbnail served by the recipe server (GET /api/recipe/still,
 * ~13 s on a Blender miss, ~0.3 s on a cache hit). Shows a spinner until the
 * image loads; `cacheBuster` is the last run id, so a fresh run re-fetches.
 */
function GlbStillPreview({
  path,
  cacheBuster,
  height,
  alt,
  view = "front",
}: {
  path: string;
  cacheBuster: string;
  height: number;
  alt: string;
  view?: RecipeStillView;
}): React.ReactElement {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the thumbnail must reset when its URL inputs change
  useEffect(() => {
    setLoaded(false);
    setFailed(false);
  }, [path, cacheBuster, view]);
  const version = cacheBuster === "" ? "0" : cacheBuster;
  const src = recipeStillUrl(path, view, version);
  if (failed) {
    return <Typography.Text type="secondary" style={{ fontSize: 12 }}>still unavailable</Typography.Text>;
  }
  return (
    <span style={{ display: "block", position: "relative", width: "100%" }}>
      {!loaded && <Spin size="small" aria-label="loading still preview" />}
      <img
        src={src}
        alt={alt}
        style={{ display: loaded ? "block" : "none", width: "100%", height, objectFit: "contain", background: "#f5f5f5", borderRadius: 4 }}
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
      />
    </span>
  );
}

function FileImagePreview({ src, height, alt }: { src: string; height: number; alt: string }): React.ReactElement {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the thumbnail must reset when its URL changes
  useEffect(() => {
    setLoaded(false);
    setFailed(false);
  }, [src]);
  if (failed) {
    return <Typography.Text type="secondary" style={{ fontSize: 12 }}>preview unavailable</Typography.Text>;
  }
  return (
    <span style={{ display: "block", position: "relative", width: "100%" }}>
      {!loaded && <Spin size="small" aria-label="loading still preview" />}
      <img
        src={src}
        alt={alt}
        style={{ display: loaded ? "block" : "none", width: "100%", height, objectFit: "contain", background: "#f5f5f5", borderRadius: 4 }}
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
      />
    </span>
  );
}

function fileSrc(path: string, cacheBuster: string): string {
  return `/api/recipe/file?path=${encodeURIComponent(path)}&v=${cacheBuster === "" ? "0" : cacheBuster}`;
}

export function RecipeNodeView(props: NodeProps<RecipeFlowNode>): React.ReactElement {
  const { data } = props;
  const {
    node,
    upstreamNames,
    edgeSeedByInput: seedByInput,
    fallbackPreview,
    runInfo,
    inputKinds,
    flash,
    cacheBuster,
    saving,
    onSaveParam,
    onToggleKeepParam,
    onRunFromHere,
    runStarting,
    openLog,
    onLogOpenChange,
  } = data;
  const inputs = node.params.filter((param) => param.source.from === "artifact");
  const familyColor = FAMILY_COLORS[node.family];
  const { visible, hidden } = sortEditableFirst(node.params);
  const [elapsedNow, setElapsedNow] = useState(Date.now());
  const isRunning = runInfo?.status === "running";
  useEffect(() => {
    if (!isRunning) return undefined;
    const timer = window.setInterval(() => setElapsedNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isRunning]);
  const runStarted = runInfo?.startedAt === undefined ? elapsedNow : Date.parse(runInfo.startedAt);
  const elapsedSeconds = Math.max(0, Math.floor((elapsedNow - (Number.isNaN(runStarted) ? elapsedNow : runStarted)) / 1000));
  const effectiveState = isRunning
    ? { color: STATUS_COLORS["running"] ?? "#1677ff", label: "running" }
    : runInfo?.status === "failed" || runInfo?.status === "error"
      ? { color: STATUS_COLORS["failed"] ?? "#cf1322", label: "failed" }
      : NODE_STATE_PRESENTATION[node.state.kind];
  const logTail = runInfo?.logTail ?? (node.state.kind === "failed" ? node.state.lastRun?.logTail : undefined);
  const logLines = logTail?.split("\n") ?? [];
  const lastLogLines = logLines.slice(-6).join("\n");
  const displayedLogLineCount = Math.min(6, logLines.length);
  const autoOpenLog = isRunning || node.state.kind === "failed" || runInfo?.status === "failed" || runInfo?.status === "error";

  const ownGlb = node.outputs.find((output) => output.kind === "glb" && output.exists);
  const ownImage = node.outputs.find((output) => output.kind === "image" && output.exists);
  const ownPreviewPath = node.outputs.find((output) => output.preview !== undefined && output.exists)?.preview;
  const [fullOpen, setFullOpen] = useState(false);
  const faceFirst = node.family === "actor" && ["eye_texture", "strand_hair", "teeth_swap"].includes(node.stepId);
  const [actorView, setActorView] = useState<"body" | "face">(faceFirst ? "face" : "body");
  const previewArtifact =
    ownGlb !== undefined
      ? { path: ownGlb.resolvedPath, kind: "glb" as const }
      : ownImage !== undefined
        ? { path: ownImage.resolvedPath, kind: "image" as const }
        : ownPreviewPath !== undefined
          ? { path: ownPreviewPath, kind: "image" as const }
          : fallbackPreview !== null
            ? { path: fallbackPreview.path, kind: fallbackPreview.kind }
            : null;
  const showActorViews = node.family === "actor" && previewArtifact?.kind === "glb";
  const stillView: RecipeStillView = showActorViews && actorView === "face" ? "face" : "front";

  const previewLabel =
    ownGlb !== undefined
      ? `${ownGlb.name} (own output)`
      : ownImage !== undefined
        ? `${ownImage.name} (own output)`
        : ownPreviewPath !== undefined
          ? "output preview"
          : fallbackPreview?.label ?? null;

  return (
    <div
      className="recipe-node"
      data-testid={`recipe-node-${node.nodeId}`}
      data-node-state={node.state.kind}
      style={{
        borderStyle: "solid",
        borderWidth: 2,
        borderTopColor: effectiveState.color,
        borderRightColor: effectiveState.color,
        borderBottomColor: effectiveState.color,
        borderLeftWidth: 5,
        borderLeftColor: familyColor,
        borderRadius: 8,
        background: "#fff",
        color: "#1f1f1f",
        padding: 8,
        width: 340,
        maxWidth: 360,
        fontSize: 12,
        boxShadow: flash ? `0 0 0 5px ${effectiveState.color}55` : "0 2px 8px rgba(0,0,0,0.08)",
        transition: "box-shadow 160ms ease",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 2, minWidth: 0 }}>
        <Typography.Text strong style={{ ...ellipsis, flex: "1 1 auto", fontSize: 13 }} title={node.title}>
          {node.title}
        </Typography.Text>
        <Tag
          data-testid={`node-state-${node.nodeId}`}
          title={node.state.reason}
          aria-label={`node state: ${effectiveState.label}`}
          style={{ margin: 0, flexShrink: 0, fontSize: 10, color: effectiveState.color, borderColor: effectiveState.color, background: `${effectiveState.color}12` }}
        >
          {isRunning && <Spin size="small" style={{ marginRight: 4 }} />}
          {effectiveState.label}{isRunning ? ` ${elapsedSeconds}s` : ""}
        </Tag>
        <Tag style={{ margin: 0, flexShrink: 0, fontSize: 10 }}>{node.runKind}</Tag>
        <Tag color={familyColor === "#1677ff" ? "blue" : familyColor === "#52c41a" ? "green" : "orange"} style={{ margin: 0, flexShrink: 0, fontSize: 10 }}>
          {node.family}
        </Tag>
      </div>
      <div style={{ ...ellipsis, color: "#8c8c8c", fontSize: 11, marginBottom: 4 }} title={node.tool}>
        {toolBasename(node.tool)}
      </div>

      {isRunning && <progress aria-label={`Progress for ${node.title}`} style={{ width: "100%", height: 5 }} />}
      <div style={{ marginTop: 4 }}>
        <span style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <Typography.Text strong style={{ fontSize: 12 }}>Preview</Typography.Text>
          {showActorViews && (
            <Segmented
              className="recipe-view-segmented"
              size="small"
              aria-label={`Preview view for ${node.title}`}
              value={actorView}
              options={[{ label: "Body", value: "body" }, { label: "Face", value: "face" }]}
              onChange={(value) => setActorView(value as "body" | "face")}
            />
          )}
        </span>
        <div style={{ fontSize: 11, color: "#8c8c8c", marginBottom: 2 }}>
          {previewLabel ?? "no preview yet"}
        </div>
        {previewArtifact !== null && (
          <button
            type="button"
            aria-label={`Open full-size preview for ${node.title}`}
            onClick={() => setFullOpen(true)}
            className="recipe-preview-button"
            style={{ display: "block", width: "100%", padding: 2, border: "1px solid transparent", borderRadius: 6, background: "none", cursor: "zoom-in", textAlign: "left" }}
          >
            {ownGlb !== undefined ? (
              <GlbStillPreview path={ownGlb.resolvedPath} cacheBuster={cacheBuster} height={200} view={stillView} alt={`${ownGlb.name} ${actorView} still preview`} />
            ) : ownImage !== undefined ? (
              <FileImagePreview src={fileSrc(ownImage.resolvedPath, cacheBuster)} height={200} alt={`${ownImage.name} preview`} />
            ) : ownPreviewPath !== undefined ? (
              <FileImagePreview src={fileSrc(ownPreviewPath, cacheBuster)} height={200} alt="output preview" />
            ) : fallbackPreview !== null ? (
              fallbackPreview.kind === "glb" ? (
                <GlbStillPreview path={fallbackPreview.path} cacheBuster={cacheBuster} height={200} view={stillView} alt={`${fallbackPreview.label} ${actorView} still preview`} />
              ) : (
                <FileImagePreview src={fileSrc(fallbackPreview.path, cacheBuster)} height={200} alt={`${fallbackPreview.label} preview`} />
              )
            ) : null}
          </button>
        )}
        {previewArtifact !== null && (
          <RecipeArtifactViewer
            title={`${node.title} — preview`}
            open={fullOpen}
            onClose={() => setFullOpen(false)}
            artifact={previewArtifact}
            version={cacheBuster}
          />
        )}
      </div>

      {inputs.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <Typography.Text strong style={{ fontSize: 12 }}>Inputs</Typography.Text>
          <div style={{ marginTop: 2 }}>
            {inputs.map((param) => (
              <div key={param.dest} style={{ ...rowGrid, gridTemplateColumns: "104px minmax(0, 1fr)" }}>
                <span style={{ ...ellipsis, fontFamily: "monospace", fontSize: 12 }} title={param.dest}>
                  {param.dest}
                </span>
                <span style={{ ...ellipsis, fontSize: 12, minWidth: 0 }} title={upstreamNames[param.dest] ?? "unknown"}>
                  ← <Typography.Text style={{ fontSize: 12 }}>{upstreamNames[param.dest] ?? "unknown"}</Typography.Text>{" "}
                  {seedByInput[param.dest] !== undefined && (
                    <Tag color="purple" style={{ margin: 0, fontSize: 10 }} title="input resolved to the shipped seed artifact">
                      seed: {seedByInput[param.dest]}
                    </Tag>
                  )}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div style={{ marginTop: 6, position: "relative", minWidth: 0 }}>
        <Typography.Text strong style={{ fontSize: 12 }}>Parameters</Typography.Text>
        <div style={{ marginTop: 2 }}>
          {visible.map((param) => (
            <ParamRow key={param.dest} nodeId={node.nodeId} param={param} saving={saving} onSaveParam={onSaveParam} onToggleKeepParam={onToggleKeepParam} />
          ))}
          {hidden.length > 0 && (
            <details style={{ marginTop: 4 }}>
              <summary style={{ cursor: "pointer", fontSize: 12, color: "#595959" }}>
                {hidden.length} more (defaults/table)
              </summary>
              <div style={{ marginTop: 2 }}>
                {hidden.map((param) => (
                  <ParamRow key={param.dest} nodeId={node.nodeId} param={param} saving={saving} onSaveParam={onSaveParam} onToggleKeepParam={onToggleKeepParam} />
                ))}
              </div>
            </details>
          )}
          {visible.length === 0 && hidden.length === 0 && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>no params</Typography.Text>
          )}
        </div>
      </div>

      {node.outputs.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <Typography.Text strong style={{ fontSize: 12 }}>Outputs</Typography.Text>
          <div style={{ marginTop: 2 }}>
            {node.outputs.map((output) => (
              <div key={output.name} title={output.resolvedPath} style={{ ...ellipsis, fontSize: 12, opacity: output.exists ? 1 : 0.6 }}>
                <span style={{ fontFamily: "monospace" }} title={output.resolvedPath}>{output.name}</span>{" "}
                <Typography.Text type="secondary" style={{ fontSize: 11 }}>({output.kind})</Typography.Text>{" "}
                {output.exists && <Tag color="green" style={{ margin: 0, fontSize: 10 }}>shipped</Tag>}
              </div>
            ))}
          </div>
        </div>
      )}

      {lastLogLines !== "" && (
        <details
          open={autoOpenLog || openLog}
          onToggle={(event) => {
            if (!autoOpenLog) onLogOpenChange(node.nodeId, event.currentTarget.open);
          }}
          style={{ marginTop: 8 }}
        >
          <summary style={{ cursor: "pointer", fontWeight: 600 }}>Log ({displayedLogLineCount} lines)</summary>
          <pre
            data-testid={`node-log-${node.nodeId}`}
            style={{ maxHeight: 132, overflow: "auto", margin: "4px 0", padding: 8, background: runInfo?.status === "failed" || runInfo?.status === "error" ? "#2b1113" : "#111827", color: runInfo?.status === "failed" || runInfo?.status === "error" ? "#ffccc7" : "#e5e7eb", borderRadius: 4, fontSize: 11, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
          >
            {lastLogLines}
          </pre>
        </details>
      )}

      {node.seededPicks !== undefined && node.seededPicks.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <Typography.Text strong style={{ fontSize: 12 }}>Seeded picks</Typography.Text>
          <ul style={{ margin: "2px 0", paddingLeft: 16 }}>
            {node.seededPicks.map((pick) => (
              <li key={pick.pointer} style={{ fontSize: 12 }}>
                <Typography.Text code>{pick.pointer}</Typography.Text> = {formatRecipeValue(pick.value)}{" "}
                <Typography.Text type="secondary">(seed {formatRecipeValue(pick.seed)} · {pick.note})</Typography.Text>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div style={{ marginTop: 8 }}>
        <Button size="small" aria-label={`Run from here: ${node.title}`} loading={runStarting} onClick={() => onRunFromHere(node.nodeId)}>
          Run from here
        </Button>
      </div>

      {inputs.map((param, index) => (
        <Handle
          key={`in-${param.dest}`}
          type="target"
          position={Position.Left}
          id={`in-${param.dest}`}
          title={`${param.dest}: ${inputKinds[param.dest] ?? "other"}`}
          style={{ width: 11, height: 11, top: `${((index + 1) / (inputs.length + 1)) * 100}%`, background: OUTPUT_KIND_COLORS[inputKinds[param.dest] ?? "other"], border: "2px solid #fff" }}
        />
      ))}
      {node.outputs.map((output, index) => (
        <Handle
          key={`out-${output.name}`}
          type="source"
          position={Position.Right}
          id={`out-${output.name}`}
          title={`${output.name}: ${output.kind}`}
          style={{ width: 11, height: 11, top: `${((index + 1) / (node.outputs.length + 1)) * 100}%`, background: OUTPUT_KIND_COLORS[output.kind], border: "2px solid #fff" }}
        />
      ))}
    </div>
  );
}

export function RecipeGroupView(props: NodeProps<RecipeGroupNode>): React.ReactElement {
  const { data } = props;
  return (
    <div
      data-testid={`recipe-group-${data.label}`}
      title={data.label}
      style={{
        width: data.width,
        padding: "6px 10px",
        background: "rgba(22, 119, 255, 0.06)",
        border: "1px dashed #91caff",
        borderRadius: 8,
        fontSize: 12,
        fontWeight: 600,
        color: "#0958d9",
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
        pointerEvents: "none",
      }}
    >
      {data.label}
    </div>
  );
}

export function upstreamNameMap(nodeId: string, nodes: RecipeNode[], edges: RecipeEdge[]): Record<string, string> {
  const byId = new Map(nodes.map((node) => [node.nodeId, node.title]));
  const map: Record<string, string> = {};
  for (const edge of edges) {
    if (edge.to === nodeId) {
      map[edge.toInput] = byId.get(edge.from) ?? edge.from;
    }
  }
  return map;
}

/** toInput dest -> seed marker for edges that carry one (e.g. "shipped"). */
export function edgeSeedByInput(nodeId: string, edges: RecipeEdge[]): Record<string, string> {
  const map: Record<string, string> = {};
  for (const edge of edges) {
    const seed = (edge as RecipeEdge & { seed?: string }).seed;
    if (edge.to === nodeId && seed !== undefined) {
      map[edge.toInput] = seed;
    }
  }
  return map;
}
