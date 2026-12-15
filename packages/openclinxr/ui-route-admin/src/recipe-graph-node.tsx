import type {
  RecipeEdge,
  RecipeNode,
  RecipeParamView,
} from "@openclinxr/factory-station-core/recipe-graph";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { Button, Drawer, Input, InputNumber, Select, Spin, Switch, Tag, Typography } from "antd";
import { useEffect, useState } from "react";

export type RecipeFlowNodeData = {
  node: RecipeNode;
  /** toInput dest -> upstream node title, resolved from RecipeEdge list. */
  upstreamNames: Record<string, string>;
  /** toInput dest -> edge seed marker (e.g. "shipped"), when the compiler set one. */
  edgeSeedByInput: Record<string, string>;
  /** Fallback still/file when the node has no existing output of its own. */
  fallbackPreview: { path: string; kind: "glb" | "image"; label: string } | null;
  /** Latest run status for this node, if a run is active. */
  runStatus?: string;
  cacheBuster: string;
  saving: boolean;
  onSaveParam: (nodeId: string, dest: string, value: unknown) => Promise<void>;
  onRunFromHere: (nodeId: string) => void;
  runStarting: boolean;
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

function statusColor(status: string | undefined): string {
  if (status === undefined) return "#d9d9d9";
  return STATUS_COLORS[status] ?? "#d9d9d9";
}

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

function sourceTag(source: RecipeParamView["source"]): string {
  switch (source.from) {
    case "case":
      return "case";
    case "artifact":
      return "artifact";
    case "output":
      return "output";
    case "const":
      return "const";
    case "param":
      return "param";
  }
}

/** Resolution origin for a param: case | override | table | default | bind. */
function originOf(param: RecipeParamView): string {
  return param.origin;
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

  let control: React.ReactElement;
  if (param.type === "boolean") {
    control = <Switch aria-label={label} checked={draft === true} onChange={(checked) => setDraft(checked)} />;
  } else if (param.choices !== null && param.choices.length > 0) {
    control = (
      <Select
        aria-label={label}
        style={{ minWidth: 140, maxWidth: "100%" }}
        value={formatRecipeValue(draft)}
        options={param.choices.map((choice) => ({ value: formatRecipeValue(choice), label: formatRecipeValue(choice) }))}
        onChange={(next) => setDraft(next)}
      />
    );
  } else if (param.type === "integer" || param.type === "number") {
    control = (
      <InputNumber
        aria-label={label}
        style={{ width: "100%" }}
        value={typeof draft === "number" ? draft : null}
        onChange={(next) => setDraft(next)}
      />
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

  return (
    <span>
      {control}{" "}
      <Button
        type="primary"
        size="small"
        aria-label={`Save ${param.dest}`}
        loading={saving}
        onClick={() => void onSave(nodeId, param.dest, draft)}
      >
        Save
      </Button>{" "}
      <Button size="small" aria-label={`Cancel editing ${param.dest}`} onClick={onCancel}>
        Cancel
      </Button>
    </span>
  );
}

function sortEditableFirst(params: RecipeParamView[]): { visible: RecipeParamView[]; hidden: RecipeParamView[] } {
  const rank = (param: RecipeParamView): number => {
    if (!param.editable) return 99;
    if (param.origin === "case") return 0;
    if (param.origin === "override") return 1;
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
  gridTemplateColumns: "104px minmax(0, 1fr) auto",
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
}: {
  nodeId: string;
  param: RecipeParamView;
  saving: boolean;
  onSaveParam: (nodeId: string, dest: string, value: unknown) => Promise<void>;
}): React.ReactElement {
  const [editing, setEditing] = useState(false);
  const origin = originOf(param);
  const valueText = formatRecipeValue(param.value);

  return (
    <div
      style={{
        ...rowGrid,
        ...(param.origin === "case" && param.editable ? { background: "#fffbe6", borderRadius: 4 } : {}),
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
            <Typography.Text style={{ ...ellipsis, fontSize: 12, flex: "1 1 auto" }} title={valueText}>
              {valueText === "" ? <span style={{ color: "#bfbfbf" }}>—</span> : valueText}
            </Typography.Text>
            {param.editable ? (
              <Button size="small" type="link" aria-label={`Edit ${param.dest}`} onClick={() => setEditing(true)}>
                Edit
              </Button>
            ) : (
              <span title={readOnlyReason(param)} aria-label={`read-only: ${readOnlyReason(param)}`}>
                <LockGlyph /> <Typography.Text type="secondary" style={{ fontSize: 11 }}>locked</Typography.Text>
              </span>
            )}
          </span>
        )}
      </span>
      <span style={{ display: "flex", gap: 2, flexShrink: 0 }}>
        <Tag style={{ margin: 0, fontSize: 10, lineHeight: "18px" }}>{sourceTag(param.source)}</Tag>
        <Tag title={`resolved from ${origin}`} color={ORIGIN_COLORS[origin] ?? "default"} style={{ margin: 0, fontSize: 10, lineHeight: "18px" }}>
          {origin}
        </Tag>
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
}: {
  path: string;
  cacheBuster: string;
  height: number;
  alt: string;
}): React.ReactElement {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setLoaded(false);
    setFailed(false);
  }, [path, cacheBuster]);
  const version = cacheBuster === "" ? "0" : cacheBuster;
  const src = `/api/recipe/still?path=${encodeURIComponent(path)}&view=front&v=${encodeURIComponent(version)}`;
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
  const { node, upstreamNames, edgeSeedByInput: seedByInput, fallbackPreview, runStatus, cacheBuster, saving, onSaveParam, onRunFromHere, runStarting } = data;
  const inputs = node.params.filter((param) => param.source.from === "artifact");
  const color = statusColor(runStatus);
  const familyColor = FAMILY_COLORS[node.family];
  const { visible, hidden } = sortEditableFirst(node.params);

  const ownGlb = node.outputs.find((output) => output.kind === "glb" && output.exists);
  const ownImage = node.outputs.find((output) => output.kind === "image" && output.exists);
  const ownPreviewPath = node.outputs.find((output) => output.preview !== undefined && output.exists)?.preview;
  const [fullOpen, setFullOpen] = useState(false);
  const fullSrc =
    ownGlb !== undefined
      ? `/api/recipe/still?path=${encodeURIComponent(ownGlb.resolvedPath)}&view=front&v=${cacheBuster === "" ? "0" : cacheBuster}`
      : ownImage !== undefined
        ? fileSrc(ownImage.resolvedPath, cacheBuster)
        : ownPreviewPath !== undefined
          ? fileSrc(ownPreviewPath, cacheBuster)
          : fallbackPreview !== null
            ? fallbackPreview.kind === "glb"
              ? `/api/recipe/still?path=${encodeURIComponent(fallbackPreview.path)}&view=front&v=${cacheBuster === "" ? "0" : cacheBuster}`
              : fileSrc(fallbackPreview.path, cacheBuster)
            : null;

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
      style={{
        border: `2px solid ${runStatus === undefined ? "#d9d9d9" : color}`,
        borderLeft: `5px solid ${familyColor}`,
        borderRadius: 8,
        background: "#fff",
        color: "#1f1f1f",
        padding: 8,
        width: 340,
        maxWidth: 360,
        fontSize: 12,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 2, minWidth: 0 }}>
        <span
          data-testid={`status-dot-${node.nodeId}`}
          title={runStatus ?? "not run"}
          aria-label={`run status: ${runStatus ?? "not run"}`}
          style={{ width: 10, height: 10, borderRadius: "50%", background: color, flexShrink: 0 }}
        />
        <Typography.Text strong style={{ ...ellipsis, flex: "1 1 auto", fontSize: 13 }} title={node.title}>
          {node.title}
        </Typography.Text>
        <Tag style={{ margin: 0, flexShrink: 0, fontSize: 10 }}>{node.runKind}</Tag>
        <Tag color={familyColor === "#1677ff" ? "blue" : familyColor === "#52c41a" ? "green" : "orange"} style={{ margin: 0, flexShrink: 0, fontSize: 10 }}>
          {node.family}
        </Tag>
      </div>
      <div style={{ ...ellipsis, color: "#8c8c8c", fontSize: 11, marginBottom: 4 }} title={node.tool}>
        {toolBasename(node.tool)}
      </div>

      <div style={{ marginTop: 4 }}>
        <Typography.Text strong style={{ fontSize: 12 }}>Preview</Typography.Text>
        <div style={{ fontSize: 11, color: "#8c8c8c", marginBottom: 2 }}>
          {previewLabel ?? "no preview yet"}
        </div>
        {fullSrc !== null && (
          <button
            type="button"
            aria-label={`Open full-size preview for ${node.title}`}
            onClick={() => setFullOpen(true)}
            style={{ display: "block", width: "100%", padding: 0, border: 0, background: "none", cursor: "zoom-in", textAlign: "left" }}
          >
            {ownGlb !== undefined ? (
              <GlbStillPreview path={ownGlb.resolvedPath} cacheBuster={cacheBuster} height={160} alt={`${ownGlb.name} still preview`} />
            ) : ownImage !== undefined ? (
              <FileImagePreview src={fileSrc(ownImage.resolvedPath, cacheBuster)} height={160} alt={`${ownImage.name} preview`} />
            ) : ownPreviewPath !== undefined ? (
              <FileImagePreview src={fileSrc(ownPreviewPath, cacheBuster)} height={160} alt="output preview" />
            ) : fallbackPreview !== null ? (
              fallbackPreview.kind === "glb" ? (
                <GlbStillPreview path={fallbackPreview.path} cacheBuster={cacheBuster} height={160} alt={`${fallbackPreview.label} still preview`} />
              ) : (
                <FileImagePreview src={fileSrc(fallbackPreview.path, cacheBuster)} height={160} alt={`${fallbackPreview.label} preview`} />
              )
            ) : null}
          </button>
        )}
        <Drawer title={`${node.title} — preview`} open={fullOpen} onClose={() => setFullOpen(false)} size={640}>
          {fullSrc !== null && (
            <img src={fullSrc} alt={`${node.title} full-size preview`} style={{ width: "100%", objectFit: "contain", background: "#f5f5f5" }} />
          )}
        </Drawer>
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
            <ParamRow key={param.dest} nodeId={node.nodeId} param={param} saving={saving} onSaveParam={onSaveParam} />
          ))}
          {hidden.length > 0 && (
            <details style={{ marginTop: 4 }}>
              <summary style={{ cursor: "pointer", fontSize: 12, color: "#595959" }}>
                {hidden.length} more (defaults/table)
              </summary>
              <div style={{ marginTop: 2 }}>
                {hidden.map((param) => (
                  <ParamRow key={param.dest} nodeId={node.nodeId} param={param} saving={saving} onSaveParam={onSaveParam} />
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
              <div key={output.name} style={{ ...ellipsis, fontSize: 12, opacity: output.exists ? 1 : 0.6 }}>
                <span style={{ fontFamily: "monospace" }} title={output.resolvedPath}>{output.name}</span>{" "}
                <Typography.Text type="secondary" style={{ fontSize: 11 }}>({output.kind})</Typography.Text>{" "}
                {output.exists && <Tag color="green" style={{ margin: 0, fontSize: 10 }}>shipped</Tag>}
              </div>
            ))}
          </div>
        </div>
      )}

      {node.seededPicks !== undefined && node.seededPicks.length > 0 && (
        <div style={{ marginTop: 6 }}>
          <Typography.Text strong style={{ fontSize: 12 }}>Seeded picks</Typography.Text>
          <ul style={{ margin: "2px 0", paddingLeft: 16 }}>
            {node.seededPicks.map((pick) => (
              <li key={pick.pointer} style={{ fontSize: 12 }}>
                <Typography.Text code>{pick.pointer}</Typography.Text> = {formatRecipeValue(pick.value)}{" "}
                <Typography.Text type="secondary">(seed {formatRecipeValue(pick.seed)})</Typography.Text>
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

      {inputs.map((param) => (
        <Handle key={`in-${param.dest}`} type="target" position={Position.Left} id={`in-${param.dest}`} />
      ))}
      {node.outputs.map((output) => (
        <Handle key={`out-${output.name}`} type="source" position={Position.Right} id={`out-${output.name}`} />
      ))}
    </div>
  );
}

export function RecipeGroupView(props: NodeProps<RecipeGroupNode>): React.ReactElement {
  const { data } = props;
  return (
    <div
      data-testid={`recipe-group-${data.label}`}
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
