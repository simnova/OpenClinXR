import type {
  RecipeGraph,
  RecipeNode,
  RecipeParamView,
  RecipeParamWriteResponse,
} from "@openclinxr/factory-station-core/recipe-graph";
import { Button, InputNumber, Select, Spin, Switch, Tag, Typography } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";

/**
 * F2: "Check the recipe" — the plain list a doctor reviews before the
 * detailed graph. One list (Patient, Face and skin, Hair, Clothes, Room,
 * Equipment); every value comes from the same compiled graph and every
 * edit goes through the same param route as the graph — no second state.
 * No station names, file names, codes or JSON appear on this page:
 * values are shown in plain words and edits offer the station's own
 * choices under plain labels.
 */

const SKIN_TONE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "warm_light_child", label: "Very light warm" },
  { value: "warm_light", label: "Light warm" },
  { value: "warm_medium", label: "Medium warm" },
  { value: "medium_warm", label: "Deeper warm" },
  { value: "deep_warm", label: "Deep warm" },
];

const HAIR_COLOUR_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "black", label: "Black" },
  { value: "dark_brown", label: "Dark brown" },
  { value: "brown", label: "Brown" },
  { value: "light_brown", label: "Light brown" },
];

const HAIR_STYLE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "toigo_blunt_bob_with_bangs", label: "Bob with a fringe" },
  { value: "toigo_blunt_bob", label: "Bob" },
  { value: "toigo_curled_under_bob_with_bangs", label: "Curled-under bob with a fringe" },
  { value: "toigo_curled_under_bob", label: "Curled-under bob" },
  { value: "mhair02", label: "Short cut" },
  { value: "cortu_short_messy_hair", label: "Short messy hair" },
];

const BUILD_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "slender", label: "Slim" },
  { value: "average", label: "Average" },
  { value: "athletic", label: "Athletic" },
  { value: "heavy", label: "Heavy" },
];

/** Known strand-hair grooms by their folder name (their manifest descriptions). */
const GROOM_LABELS: Record<string, string> = {
  gown1: "Short, side part",
  gown2: "Short, side part",
  kevin1: "Short, side part",
  nurse1: "Shoulder length, side part",
  ob1: "Shoulder length, centre part",
  ob2: "Shoulder length, centre part",
  parent1: "Chin-length bob, side part",
  parent2: "Shoulder length, bangs",
  parent3: "Shoulder length, side part",
  parent4: "Shoulder length, side part",
  phys1: "Short, side part",
  street1: "Short, side part",
  street2: "Short, side part",
  v2: "Chin-length bob, side part",
  v3: "Shoulder length, curtain bangs",
  v4: "Shoulder length, side-swept fringe",
  v5: "Shoulder length, side part",
  v6: "Shoulder length, side part",
  v6f: "Shoulder length, side part",
  v6s: "Shoulder length, side part",
  v7: "Shoulder length, side part",
};

function hexColourWords(hex: string): string {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (match === null) return hex;
  const value = Number.parseInt(match[1] as string, 16);
  const r = ((value >> 16) & 255) / 255;
  const g = ((value >> 8) & 255) / 255;
  const b = (value & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const delta = max - min;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  if (lightness < 0.07) return "Black";
  if (saturation < 0.14) {
    if (lightness < 0.2) return "Dark grey";
    if (lightness < 0.45) return "Grey";
    return "Light grey";
  }
  let hue = 0;
  if (delta !== 0) {
    if (max === r) hue = 60 * (((g - b) / delta) % 6);
    else if (max === g) hue = 60 * ((b - r) / delta + 2);
    else hue = 60 * ((r - g) / delta + 4);
  }
  if (hue < 0) hue += 360;
  if (hue < 15 || hue >= 345) return lightness < 0.35 ? "Dark red-brown" : "Red-brown";
  if (hue < 50) {
    if (lightness < 0.18) return "Dark brown";
    if (lightness < 0.38) return "Brown";
    return "Light brown";
  }
  if (hue < 75) return lightness < 0.35 ? "Dark blonde" : "Blonde";
  return "Grey";
}

/** A station choice or case token in plain words — never a code, path or hex. */
export function plainWords(value: unknown): string {
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (typeof value !== "string") return "";
  const text = value.trim();
  if (text.length === 0) return "";
  if (/^#[0-9a-f]{6}$/i.test(text)) return hexColourWords(text);
  const skin = SKIN_TONE_OPTIONS.find((option) => option.value === text);
  if (skin !== undefined) return skin.label;
  const hairColour = HAIR_COLOUR_OPTIONS.find((option) => option.value === text);
  if (hairColour !== undefined) return hairColour.label;
  const hairStyle = HAIR_STYLE_OPTIONS.find((option) => option.value === text);
  if (hairStyle !== undefined) return hairStyle.label;
  const build = BUILD_OPTIONS.find((option) => option.value === text);
  if (build !== undefined) return build.label;
  if (text === "mhair02") return "Short cut";
  // A file path (strand-hair groom): show its plain description, never the path.
  if (text.includes("/")) {
    const base = text.split("/").filter((part) => part.length > 0).at(-1) ?? text;
    return GROOM_LABELS[base] ?? plainWords(base);
  }
  const cleaned = text
    .replace(/\.mhclo$/i, "")
    .replace(/_room_v\d+$/i, " room")
    .replace(/^(toigo_|cortu_|punkduck_|culturalibre_|mindfront_)/i, "")
    .replace(/[_-]+/g, " ")
    .trim();
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

function sourceWord(param: RecipeParamView | undefined): string | undefined {
  // No value, no source claim: a case-bound param the case does not hold
  // yet must not read "From your case" next to "Not set yet".
  if (param === undefined || param.value === null || param.value === undefined || param.value === "") return undefined;
  if (param.pick?.kept === true) return "Kept";
  if (param.pick?.source === "ai") return "Filled in by AI";
  if (param.pick?.source === "person") return "You set this";
  if (param.pick?.source === "case" || param.origin === "case") return "From your case";
  if (param.origin === "override") return "You set this";
  return undefined;
}

function isSetFromCaseOrPick(param: RecipeParamView | undefined): boolean {
  if (param === undefined) return false;
  if (param.pick !== undefined) return true;
  // A case-bound param whose case value is absent (origin "case", value
  // null) is NOT set: it must read "Not set yet", never blank.
  return param.origin === "case" && param.value !== null && param.value !== undefined && param.value !== "";
}

/** F2b-5: the actor's display name from the compiled graph, when the case carries one. */
function actorNameOf(graph: RecipeGraph, actorId: string): string | undefined {
  return graph.nodes.find((candidate) => candidate.actorId === actorId && candidate.actorName !== undefined)?.actorName;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => undefined);
    const serverMessage =
      body !== null && typeof body === "object" ? (body as Record<string, unknown>)["error"] : undefined;
    throw new Error(
      typeof serverMessage === "string" && serverMessage.length > 0 ? serverMessage : `request failed: ${url} (${response.status})`,
    );
  }
  return (await response.json()) as T;
}

function nodeOf(graph: RecipeGraph, actorId: string, stepId: string): RecipeNode | undefined {
  return graph.nodes.find((candidate) => candidate.actorId === actorId && candidate.stepId === stepId);
}

function paramOf(graph: RecipeGraph, actorId: string, stepId: string, dest: string): RecipeParamView | undefined {
  return nodeOf(graph, actorId, stepId)?.params.find((candidate) => candidate.dest === dest);
}

function phenotypeOf(graph: RecipeGraph, actorId: string): Record<string, unknown> {
  const raw = paramOf(graph, actorId, "anny_guide", "params")?.value;
  const parsed = typeof raw === "string" ? (JSON.parse(raw) as Record<string, unknown>) : (raw as Record<string, unknown> | undefined);
  const inner = parsed?.["phenotype"];
  return inner !== null && typeof inner === "object" && !Array.isArray(inner) ? (inner as Record<string, unknown>) : {};
}

function roleWordOf(graph: RecipeGraph, actorId: string): string {
  const raw = paramOf(graph, actorId, "anny_guide", "params")?.value;
  const parsed = typeof raw === "string" ? (JSON.parse(raw) as Record<string, unknown>) : (raw as Record<string, unknown> | undefined);
  const role = parsed?.["actor_role"] ?? paramOf(graph, actorId, "mpfb_bake", "actor_role")?.value;
  return typeof role === "string" && role.length > 0 ? plainWords(role) : "Person";
}

function sexWordOf(phenotype: Record<string, unknown>): string | undefined {
  const direct = phenotype["sex"];
  if (direct === "female" || direct === "male") return direct === "female" ? "Female" : "Male";
  const presentation = phenotype["gender_presentation"];
  if (typeof presentation !== "string") return undefined;
  if (presentation.includes("female")) return "Female";
  if (presentation.includes("male")) return "Male";
  return plainWords(presentation);
}

function pictureFor(nodes: readonly RecipeNode[]): React.ReactElement | null {
  for (const candidate of nodes) {
    const glb = candidate.outputs.find((output) => output.exists && output.kind === "glb");
    if (glb !== undefined) {
      return (
        <img
          alt="Built preview"
          src={`/api/recipe/still?path=${encodeURIComponent(glb.resolvedPath)}&view=front`}
          style={{ width: 180, height: 180, objectFit: "contain", background: "#f5f7f8", borderRadius: 8 }}
        />
      );
    }
  }
  for (const candidate of nodes) {
    const image = candidate.outputs.find((output) => output.exists && output.kind === "image");
    if (image !== undefined) {
      return (
        <img
          alt="Built preview"
          src={`/api/recipe/file?path=${encodeURIComponent(image.resolvedPath)}`}
          style={{ width: 180, height: 180, objectFit: "contain", background: "#f5f7f8", borderRadius: 8 }}
        />
      );
    }
  }
  return null;
}

type ChoiceOption = { value: string | number | boolean; label: string };

function dedupeLabels(options: ChoiceOption[]): ChoiceOption[] {
  const counts = new Map<string, number>();
  for (const option of options) counts.set(option.label, (counts.get(option.label) ?? 0) + 1);
  const seen = new Map<string, number>();
  // Duplicate plain labels (several browns among the strand-hair hex
  // choices) get shade words by lightness rank instead of bare numbers.
  const lightnessOf = (value: string | number | boolean): number | undefined => {
    if (typeof value !== "string") return undefined;
    const match = /^#([0-9a-f]{6})$/i.exec(value.trim());
    if (match === null) return undefined;
    const hex = Number.parseInt(match[1] as string, 16);
    return (((hex >> 16) & 255) + ((hex >> 8) & 255) + (hex & 255)) / 3;
  };
  const shadeWord = (label: string, value: string | number | boolean, group: ChoiceOption[]): string => {
    const mine = lightnessOf(value);
    if (mine === undefined) return label;
    const ranks = group
      .map((option) => lightnessOf(option.value))
      .filter((entry): entry is number => entry !== undefined)
      .sort((a, b) => a - b);
    const rank = ranks.indexOf(mine);
    if (rank < 0 || ranks.length <= 1) return label;
    const fraction = rank / (ranks.length - 1);
    const word = fraction === 0 ? "darkest" : fraction < 0.34 ? "darker" : fraction < 0.67 ? "middle" : fraction < 1 ? "lighter" : "lightest";
    return `${label}, ${word}`;
  };
  return options.map((option) => {
    if ((counts.get(option.label) ?? 0) <= 1) return option;
    const index = (seen.get(option.label) ?? 0) + 1;
    seen.set(option.label, index);
    const group = options.filter((candidate) => candidate.label === option.label);
    const shaded = shadeWord(option.label, option.value, group);
    return { ...option, label: shaded !== option.label ? shaded : `${option.label} ${index}` };
  });
}

type ChoiceOptionLike = { value: string | number | boolean; label: string };

/**
 * F2b-4: one label per choice, shared by the shown value and the edit box.
 * The value text is looked up through the same deduped option list the box
 * offers, so "Brown" can never sit beside a box that reads "Brown, lighter".
 */
function labelForChoice(options: readonly ChoiceOptionLike[], value: unknown): string | undefined {
  return dedupeLabels([...options]).find((option) => option.value === value)?.label;
}

function shownChoiceText(
  param: RecipeParamView | undefined,
  options: readonly ChoiceOptionLike[],
): string {
  if (!isSetFromCaseOrPick(param)) return "Not set yet";
  return labelForChoice(options, param?.value) ?? plainWords(param?.value);
}

/**
 * F2b-1a: the room-variation box shows the current value and saves only a
 * real new whole number in range. Empty, unchanged, or out-of-range text
 * on blur/Enter saves nothing (tabbing through must never overwrite the
 * seed with 0). Remounted by the parent (key) whenever the saved value moves.
 */
function RoomVariationInput({
  current,
  onSave,
}: {
  current: number | null;
  onSave: (value: number) => void;
}): React.ReactElement {
  const [text, setText] = useState<number | null>(current);
  const committed = useRef(false);
  const commit = (): void => {
    if (committed.current) return;
    if (text === null || !Number.isInteger(text) || text < 0 || text > 999999) {
      setText(current);
      return;
    }
    if (current !== null && text === current) return;
    committed.current = true;
    onSave(text);
  };
  return (
    <InputNumber
      aria-label="Edit Room variation"
      placeholder="Variation number"
      style={{ width: 170 }}
      min={0}
      max={999999}
      precision={0}
      step={1}
      value={text}
      onChange={(value) => {
        committed.current = false;
        setText(value);
      }}
      onPressEnter={commit}
      onBlur={commit}
    />
  );
}

/** F2b-4: looks the list itself shows as "Not set yet" (station params that exist). */
function countUnfilledLooks(graph: RecipeGraph, actorIds: readonly string[]): number {
  let unfilled = 0;
  const isUnfilled = (param: RecipeParamView | undefined): boolean =>
    param !== undefined && !isSetFromCaseOrPick(param);
  for (const actorId of actorIds) {
    const phenotype = phenotypeOf(graph, actorId);
    if (isUnfilled(paramOf(graph, actorId, "mpfb_bake", "skin_tone"))) unfilled += 1;
    const buildParam = paramOf(graph, actorId, "mpfb_bake", "build");
    if (buildParam?.pick === undefined && typeof phenotype["build"] !== "string") unfilled += 1;
    if (isUnfilled(paramOf(graph, actorId, "eye_texture", "colour"))) unfilled += 1;
    const styleParam = paramOf(graph, actorId, "mpfb_bake", "hair_style");
    const styleSet =
      (typeof phenotype["hair_style"] === "string" && styleParam?.pick === undefined) || isSetFromCaseOrPick(styleParam);
    if (styleParam !== undefined && !styleSet) unfilled += 1;
    const colourParam = paramOf(graph, actorId, "strand_hair", "colour");
    const colourSet =
      colourParam?.pick !== undefined || typeof phenotype["hair_color"] === "string" || isSetFromCaseOrPick(colourParam);
    if (colourParam !== undefined && !colourSet) unfilled += 1;
    for (const dest of ["upper_mhclo", "lower_mhclo", "shoe_mhclo"]) {
      if (isUnfilled(paramOf(graph, actorId, "mpfb_bake", dest))) unfilled += 1;
    }
  }
  const roomSeed = paramOf(graph, "room", "room_chain", "seed") ?? graph.nodes.find((n) => n.family === "room")?.params.find((p) => p.dest === "seed");
  if (roomSeed !== undefined && roomSeed.pick === undefined) unfilled += 1;
  const roomNode = graph.nodes.find((n) => n.family === "room");
  for (const dest of ["lightingMood", "finishPreset"]) {
    const param = roomNode?.params.find((candidate) => candidate.dest === dest);
    if (isUnfilled(param)) unfilled += 1;
  }
  return unfilled;
}

function Line({
  label,
  valueText,
  source,
  children,
}: {
  label: string;
  valueText: string;
  source?: string | undefined;
  children?: React.ReactNode;
}): React.ReactElement {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "6px 0" }}>
      <Typography.Text strong style={{ minWidth: 150 }}>{label}</Typography.Text>
      <Typography.Text>{valueText}</Typography.Text>
      {source !== undefined ? <Tag>{source}</Tag> : null}
      {children}
    </div>
  );
}

function Row({
  title,
  picture,
  children,
}: {
  title: string;
  picture: React.ReactElement | null;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <section aria-label={title} style={{ border: "1px solid #d9d9d9", borderRadius: 10, padding: 16, marginBottom: 14, background: "#fff" }}>
      <Typography.Title level={3} style={{ marginTop: 0 }}>{title}</Typography.Title>
      <div style={{ display: "flex", gap: 18, alignItems: "flex-start", flexWrap: "wrap" }}>
        <div style={{ flex: "0 0 auto" }}>
          {picture ?? <Typography.Text type="secondary">Not built yet</Typography.Text>}
        </div>
        <div style={{ flex: "1 1 420px", minWidth: 280 }}>{children}</div>
      </div>
    </section>
  );
}

export function RecipeChecklistDetail({ scenarioId }: { scenarioId: string }): React.ReactElement {
  const [graph, setGraph] = useState<RecipeGraph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [draftConfigured, setDraftConfigured] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [draftApplied, setDraftApplied] = useState<number | null>(null);
  const graphRef = useRef<RecipeGraph | null>(null);

  const replaceGraph = useCallback((next: RecipeGraph): void => {
    graphRef.current = next;
    setGraph(next);
    setError(null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [next, draftStatus] = await Promise.all([
          fetchJson<RecipeGraph>(`/api/recipe/${scenarioId}/graph`),
          fetchJson<{ configured: boolean }>(`/api/recipe/${scenarioId}/draft`).catch(() => ({ configured: false })),
        ]);
        if (cancelled) return;
        replaceGraph(next);
        setDraftConfigured(draftStatus.configured);
      } catch (err: unknown) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [scenarioId, replaceGraph]);

  const writeParam = useCallback(
    async (nodeId: string, dest: string, value: unknown, kept?: boolean): Promise<void> => {
      setBusy(true);
      setDraftError(null);
      try {
        const body = await fetchJson<RecipeParamWriteResponse>(`/api/recipe/${scenarioId}/param`, {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            nodeId,
            dest,
            ...(kept !== undefined ? { kept } : { value }),
            ...(graphRef.current?.scenarioIdentity !== undefined ? { baseIdentity: graphRef.current.scenarioIdentity } : {}),
          }),
        });
        replaceGraph(body.graph);
      } catch (err: unknown) {
        setDraftError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [scenarioId, replaceGraph],
  );

  const runDraft = useCallback(async (): Promise<void> => {
    setBusy(true);
    setDrafting(true);
    setDraftApplied(null);
    setDraftError(null);
    try {
      const body = await fetchJson<{ applied: number; graph: RecipeGraph }>(`/api/recipe/${scenarioId}/draft`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...(graphRef.current?.scenarioIdentity !== undefined ? { baseIdentity: graphRef.current.scenarioIdentity } : {}),
        }),
      });
      replaceGraph(body.graph);
      setDraftApplied(body.applied);
    } catch (err: unknown) {
      setDraftError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setDrafting(false);
    }
  }, [scenarioId, replaceGraph]);

  /** Edit a case phenotype field through the anny params param (its case home). */
  const writePhenotypeField = useCallback(
    async (actorId: string, field: string, value: string): Promise<void> => {
      const current = graphRef.current;
      if (current === null) return;
      const node = nodeOf(current, actorId, "anny_guide");
      const param = node?.params.find((candidate) => candidate.dest === "params");
      if (node === undefined || param === undefined) return;
      const raw = param.value as Record<string, unknown>;
      const base = typeof raw === "string" ? (JSON.parse(raw) as Record<string, unknown>) : { ...raw };
      const phenotype = { ...((base["phenotype"] as Record<string, unknown> | undefined) ?? {}), [field]: value };
      await writeParam(node.nodeId, "params", JSON.stringify({ ...base, phenotype }));
    },
    [writeParam],
  );

  if (error !== null) {
    return (
      <section aria-label="Check the recipe">
        <Typography.Title level={2}>Check the recipe</Typography.Title>
        <Typography.Paragraph>{error}</Typography.Paragraph>
      </section>
    );
  }
  if (graph === null) {
    return (
      <section aria-label="Check the recipe">
        <Typography.Title level={2}>Check the recipe</Typography.Title>
        <Spin aria-label="loading recipe" />
      </section>
    );
  }

  const actorIds: string[] = [];
  for (const candidate of graph.nodes) {
    if (candidate.actorId !== undefined && !actorIds.includes(candidate.actorId)) actorIds.push(candidate.actorId);
  }
  const multiActor = actorIds.length > 1;
  // F2b-5: each person gets a group headed by name and role when there is
  // more than one; aria labels carry the same group words.
  const groupWordOf = (actorId: string): string => {
    const name = actorNameOf(graph, actorId);
    const role = roleWordOf(graph, actorId);
    return name !== undefined ? `${name} (${role})` : role;
  };
  const prefixFor = (actorId: string): string => (multiActor ? `${groupWordOf(actorId)} ` : "");
  const groupHeading = (actorId: string): React.ReactElement | null =>
    multiActor ? (
      <Typography.Text strong style={{ display: "block", marginTop: 8 }}>
        {groupWordOf(actorId)}
      </Typography.Text>
    ) : null;
  const nothingLeftToFill = countUnfilledLooks(graph, actorIds) === 0;

  const choiceSelect = (input: {
    label: string;
    nodeId: string;
    dest: string;
    options: ChoiceOption[];
    current: unknown;
    showCurrent?: boolean;
  }): React.ReactElement => {
    // F2b-4: a garment pick the compile resolved to a file path still shows
    // its plain-name choice in the box (same label as the shown value).
    const tokenOf = (value: unknown): string | undefined =>
      typeof value === "string" ? value.split("/").filter((part) => part.length > 0).at(-1)?.replace(/\.mhclo$/i, "") : undefined;
    const matched =
      input.options.find((option) => option.value === input.current) ??
      input.options.find((option) => option.value === tokenOf(input.current));
    return (
      <Select
        aria-label={`Edit ${input.label}`}
        placeholder={`Change ${input.label.toLowerCase()}`}
        style={{ minWidth: 210 }}
        // A station default is not a choice anyone made: until the case or
        // a pick sets this param, the control stays on its placeholder.
        value={input.showCurrent === true && matched !== undefined ? (matched.value as string) : null}
        options={dedupeLabels(input.options).map((option) => ({ label: option.label, value: option.value }))}
        onChange={(value: string) => void writeParam(input.nodeId, input.dest, value)}
      />
    );
  };

  const keepSwitch = (label: string, node: RecipeNode, param: RecipeParamView): React.ReactElement => (
    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
      <Switch
        aria-label={`Keep this ${label}`}
        checked={param.pick?.kept === true}
        disabled={busy}
        onChange={(kept: boolean) => void writeParam(node.nodeId, param.dest, undefined, kept)}
      />
      <Typography.Text>Keep this</Typography.Text>
    </span>
  );

  const patientPictureNodes = actorIds.flatMap((actorId) => graph.nodes.filter((candidate) => candidate.actorId === actorId));
  const roomNode = graph.nodes.find((candidate) => candidate.family === "room");
  const equipmentNodes = graph.nodes.filter((candidate) => candidate.family === "equipment");

  return (
    <section aria-label="Check the recipe" style={{ maxWidth: 980 }}>
      <Typography.Title level={2}>Check the recipe</Typography.Title>
      <Typography.Paragraph type="secondary">
        Look over your patient and room. Anything filled in for you says so; change what you like and keep what is right.
      </Typography.Paragraph>
      <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginBottom: 16 }}>
        {draftConfigured === false ? (
          <Button disabled>AI drafting is not set up</Button>
        ) : (
          <Button
            type="primary"
            disabled={busy || draftConfigured === null || nothingLeftToFill}
            onClick={() => void runDraft()}
          >
            {drafting ? "Filling in..." : "Let AI fill in the rest"}
          </Button>
        )}
        {draftConfigured !== false && nothingLeftToFill ? (
          <Typography.Text type="secondary">Everything is filled in</Typography.Text>
        ) : null}
        <Link to={`/recipe/${scenarioId}`}>Open the detailed graph</Link>
      </div>
      {draftApplied !== null ? (
        <div role="status" style={{ marginBottom: 12 }}>
          <Typography.Text>{`AI filled in ${draftApplied} things. Check them.`}</Typography.Text>
        </div>
      ) : null}
      {draftError !== null ? (
        <div role="alert" style={{ marginBottom: 12 }}>
          <Typography.Text type="danger">{draftError}</Typography.Text>
        </div>
      ) : null}

      <Row title="Patient" picture={pictureFor(patientPictureNodes)}>
        {actorIds.map((actorId) => {
          const phenotype = phenotypeOf(graph, actorId);
          const age = phenotype["age"];
          const buildNode = nodeOf(graph, actorId, "anny_guide");
          const buildParam = paramOf(graph, actorId, "mpfb_bake", "build");
          const bakeNode = nodeOf(graph, actorId, "mpfb_bake");
          const buildValue =
            typeof phenotype["build"] === "string"
              ? phenotype["build"]
              : typeof buildParam?.value === "string"
                ? buildParam.value
                : undefined;
          const buildShown = buildParam?.pick !== undefined || buildValue !== undefined;
          return (
            <div key={actorId}>
              {groupHeading(actorId)}
              <Line
                label="Age"
                valueText={typeof age === "number" ? `${age} years old` : "Not set yet"}
                source={typeof age === "number" ? "From your case" : undefined}
              />
              <Line
                label="Sex"
                valueText={sexWordOf(phenotype) ?? "Not set yet"}
                source={sexWordOf(phenotype) === undefined ? undefined : "From your case"}
              />
              <Line
                label="Build"
                valueText={
                  buildShown
                    ? (labelForChoice(BUILD_OPTIONS, buildValue) ?? plainWords(buildValue))
                    : "Not set yet"
                }
                source={buildParam?.pick !== undefined ? sourceWord(buildParam) : buildValue !== undefined ? "From your case" : undefined}
              >
                {buildParam?.pick !== undefined && bakeNode !== undefined ? (
                  <>
                    <Select
                      aria-label={`Edit ${prefixFor(actorId)}Build`}
                      placeholder="Change build"
                      style={{ minWidth: 180 }}
                      value={buildValue ?? null}
                      options={dedupeLabels([...BUILD_OPTIONS]).map((option) => ({ label: option.label, value: option.value }))}
                      onChange={(value: string) => void writeParam(bakeNode.nodeId, "build", value)}
                    />
                    {keepSwitch(`${prefixFor(actorId)}Build`, bakeNode, buildParam)}
                  </>
                ) : buildNode !== undefined ? (
                  <Select
                    aria-label={`Edit ${prefixFor(actorId)}Build`}
                    placeholder="Change build"
                    style={{ minWidth: 180 }}
                    value={buildValue ?? null}
                    options={dedupeLabels([...BUILD_OPTIONS]).map((option) => ({ label: option.label, value: option.value }))}
                    onChange={(value: string) => void writePhenotypeField(actorId, "build", value)}
                  />
                ) : null}
              </Line>
            </div>
          );
        })}
      </Row>

      <Row
        title="Face and skin"
        picture={pictureFor(actorIds.flatMap((actorId) => [nodeOf(graph, actorId, "eye_texture"), nodeOf(graph, actorId, "case_skin")].filter((n): n is RecipeNode => n !== undefined)))}
      >
        {actorIds.map((actorId) => {
          const skinParam = paramOf(graph, actorId, "mpfb_bake", "skin_tone");
          const skinNode = nodeOf(graph, actorId, "mpfb_bake");
          const eyeParam = paramOf(graph, actorId, "eye_texture", "colour");
          const eyeNode = nodeOf(graph, actorId, "eye_texture");
          const eyeChoices = Array.isArray(eyeParam?.choices) ? (eyeParam?.choices as Array<string | number | boolean>) : [];
          const skinOptions = SKIN_TONE_OPTIONS.map((option) => ({ value: option.value, label: option.label }));
          const eyeOptions = eyeChoices.map((choice) => ({ value: choice, label: plainWords(choice) }));
          return (
            <div key={actorId}>
              {groupHeading(actorId)}
              <Line
                label="Skin tone"
                valueText={shownChoiceText(skinParam, skinOptions)}
                source={sourceWord(skinParam)}
              >
                {skinNode !== undefined && skinParam !== undefined ? (
                  <>
                    <Select
                      aria-label={`Edit ${prefixFor(actorId)}Skin tone`}
                      placeholder="Change skin tone"
                      style={{ minWidth: 190 }}
                      value={typeof skinParam.value === "string" ? skinParam.value : null}
                      options={dedupeLabels(skinOptions).map((option) => ({ label: option.label, value: option.value }))}
                      onChange={(value: string) => void writeParam(skinNode.nodeId, "skin_tone", value)}
                    />
                    {skinParam.pick !== undefined ? keepSwitch(`${prefixFor(actorId)}Skin tone`, skinNode, skinParam) : null}
                  </>
                ) : null}
              </Line>
              <Line
                label="Eye colour"
                valueText={shownChoiceText(eyeParam, eyeOptions)}
                source={sourceWord(eyeParam)}
              >
                {eyeNode !== undefined && eyeParam !== undefined && eyeChoices.length > 0
                  ? choiceSelect({
                      label: `${prefixFor(actorId)}Eye colour`,
                      nodeId: eyeNode.nodeId,
                      dest: "colour",
                      options: eyeChoices.map((choice) => ({ value: choice, label: plainWords(choice) })),
                      current: eyeParam.value,
                      showCurrent: isSetFromCaseOrPick(eyeParam),
                    })
                  : null}
                {eyeNode !== undefined && eyeParam?.pick !== undefined
                  ? keepSwitch(`${prefixFor(actorId)}Eye colour`, eyeNode, eyeParam)
                  : null}
              </Line>
            </div>
          );
        })}
      </Row>

      <Row
        title="Hair"
        picture={pictureFor(actorIds.flatMap((actorId) => [nodeOf(graph, actorId, "strand_hair"), nodeOf(graph, actorId, "cast_bind_check")].filter((n): n is RecipeNode => n !== undefined)))}
      >
        {actorIds.map((actorId) => {
          const phenotype = phenotypeOf(graph, actorId);
          const styleParam = paramOf(graph, actorId, "mpfb_bake", "hair_style");
          const styleNode = nodeOf(graph, actorId, "mpfb_bake");
          const colourParam = paramOf(graph, actorId, "strand_hair", "colour");
          const colourNode = nodeOf(graph, actorId, "strand_hair");
          const caseHairStyle = typeof phenotype["hair_style"] === "string" ? phenotype["hair_style"] : undefined;
          const caseHairColour = typeof phenotype["hair_color"] === "string" ? phenotype["hair_color"] : undefined;
          const styleShownFromPick = styleParam?.pick !== undefined;
          const colourShownFromPick = colourParam?.pick !== undefined;
          const styleChoices = Array.isArray(styleParam?.choices) ? (styleParam?.choices as Array<string | number | boolean>) : [];
          const colourChoices = Array.isArray(colourParam?.choices) ? (colourParam?.choices as Array<string | number | boolean>) : [];
          const styleOptions = styleChoices.map((choice) => ({ value: choice, label: plainWords(choice) }));
          const colourOptions = colourChoices.map((choice) => ({ value: choice, label: plainWords(choice) }));
          return (
            <div key={actorId}>
              {groupHeading(actorId)}
              <Line
                label="Hair style"
                valueText={
                  caseHairStyle !== undefined && !styleShownFromPick
                    ? (labelForChoice(HAIR_STYLE_OPTIONS, caseHairStyle) ?? plainWords(caseHairStyle))
                    : shownChoiceText(styleParam, styleOptions)
                }
                source={caseHairStyle !== undefined && !styleShownFromPick ? "From your case" : sourceWord(styleParam)}
              >
                {caseHairStyle !== undefined && !styleShownFromPick ? (
                  <Select
                    aria-label={`Edit ${prefixFor(actorId)}Hair style`}
                    placeholder="Change hair style"
                    style={{ minWidth: 220 }}
                    value={caseHairStyle}
                    options={HAIR_STYLE_OPTIONS.map((option) => ({ label: option.label, value: option.value }))}
                    onChange={(value: string) => void writePhenotypeField(actorId, "hair_style", value)}
                  />
                ) : styleNode !== undefined && styleParam !== undefined && styleChoices.length > 0 ? (
                  choiceSelect({
                    label: `${prefixFor(actorId)}Hair style`,
                    nodeId: styleNode.nodeId,
                    dest: "hair_style",
                    options: styleChoices.map((choice) => ({ value: choice, label: plainWords(choice) })),
                    current: styleParam.value,
                    showCurrent: isSetFromCaseOrPick(styleParam),
                  })
                ) : null}
                {styleNode !== undefined && styleParam?.pick !== undefined
                  ? keepSwitch(`${prefixFor(actorId)}Hair style`, styleNode, styleParam)
                  : null}
              </Line>
              <Line
                label="Hair colour"
                valueText={
                  colourShownFromPick
                    ? shownChoiceText(colourParam, colourOptions)
                    : caseHairColour !== undefined
                      ? (labelForChoice(HAIR_COLOUR_OPTIONS, caseHairColour) ?? plainWords(caseHairColour))
                      : "Not set yet"
                }
                source={colourShownFromPick ? sourceWord(colourParam) : caseHairColour !== undefined ? "From your case" : undefined}
              >
                {!colourShownFromPick && caseHairColour !== undefined ? (
                  <Select
                    aria-label={`Edit ${prefixFor(actorId)}Hair colour`}
                    placeholder="Change hair colour"
                    style={{ minWidth: 200 }}
                    value={caseHairColour}
                    options={HAIR_COLOUR_OPTIONS.map((option) => ({ label: option.label, value: option.value }))}
                    onChange={(value: string) => void writePhenotypeField(actorId, "hair_color", value)}
                  />
                ) : colourNode !== undefined && colourParam !== undefined && colourChoices.length > 0 ? (
                  choiceSelect({
                    label: `${prefixFor(actorId)}Hair colour`,
                    nodeId: colourNode.nodeId,
                    dest: "colour",
                    options: colourChoices.map((choice) => ({ value: choice, label: plainWords(choice) })),
                    current: colourParam.value,
                    showCurrent: colourShownFromPick || isSetFromCaseOrPick(colourParam),
                  })
                ) : null}
                {colourNode !== undefined && colourParam?.pick !== undefined
                  ? keepSwitch(`${prefixFor(actorId)}Hair colour`, colourNode, colourParam)
                  : null}
              </Line>
            </div>
          );
        })}
      </Row>

      <Row
        title="Clothes"
        picture={pictureFor(actorIds.flatMap((actorId) => [nodeOf(graph, actorId, "garment_refit")].filter((n): n is RecipeNode => n !== undefined)))}
      >
        {actorIds.map((actorId) => {
          const bakeNode = nodeOf(graph, actorId, "mpfb_bake");
          const clothesLine = (label: string, dest: string): React.ReactElement => {
            const garmentParam = paramOf(graph, actorId, "mpfb_bake", dest);
            const garmentChoices = Array.isArray(garmentParam?.choices)
              ? (garmentParam.choices as Array<string | number | boolean>)
              : [];
            const garmentOptions = garmentChoices.map((choice) => ({ value: choice, label: plainWords(choice) }));
            return (
              <Line
                label={label}
                valueText={shownChoiceText(garmentParam, garmentOptions)}
                source={sourceWord(garmentParam)}
              >
                {bakeNode !== undefined && garmentParam !== undefined && garmentChoices.length > 0 ? (
                  <>
                    {choiceSelect({
                      label: `${prefixFor(actorId)}${label}`,
                      nodeId: bakeNode.nodeId,
                      dest,
                      options: garmentOptions,
                      current: garmentParam.value,
                      showCurrent: isSetFromCaseOrPick(garmentParam),
                    })}
                    {garmentParam.pick !== undefined
                      ? keepSwitch(`${prefixFor(actorId)}${label}`, bakeNode, garmentParam)
                      : null}
                  </>
                ) : null}
              </Line>
            );
          };
          return (
            <div key={actorId}>
              {groupHeading(actorId)}
              {clothesLine("Top", "upper_mhclo")}
              {clothesLine("Trousers or dress", "lower_mhclo")}
              {clothesLine("Shoes", "shoe_mhclo")}
            </div>
          );
        })}
      </Row>

      <Row title="Room" picture={pictureFor(roomNode === undefined ? [] : [roomNode])}>
        {roomNode === undefined ? (
          <Line label="Room" valueText="Not set yet" />
        ) : (
          <>
            <Line
              label="Room type"
              valueText={plainWords(roomNode.params.find((candidate) => candidate.dest === "environmentId")?.value) || "Not set yet"}
              source={
                plainWords(roomNode.params.find((candidate) => candidate.dest === "environmentId")?.value).length > 0
                  ? "From your case"
                  : undefined
              }
            />
            <Line
              label="Room variation"
              valueText={shownChoiceText(roomNode.params.find((candidate) => candidate.dest === "seed"), [])}
              source={sourceWord(roomNode.params.find((candidate) => candidate.dest === "seed"))}
            >
              {(() => {
                const seedParam = roomNode.params.find((candidate) => candidate.dest === "seed");
                const current = seedParam?.pick !== undefined && typeof seedParam.value === "number" ? seedParam.value : null;
                return (
                  <>
                    <RoomVariationInput
                      key={String(current)}
                      current={current}
                      onSave={(value) => void writeParam(roomNode.nodeId, "seed", value)}
                    />
                    {seedParam?.pick !== undefined ? keepSwitch("Room variation", roomNode, seedParam) : null}
                  </>
                );
              })()}
            </Line>
            {(() => {
              const moodParam = roomNode.params.find((candidate) => candidate.dest === "lightingMood");
              if (moodParam === undefined) return null;
              const moodChoices = Array.isArray(moodParam.choices) ? (moodParam.choices as Array<string | number | boolean>) : [];
              const moodOptions = moodChoices.map((choice) => ({ value: choice, label: plainWords(choice) }));
              return (
                <Line label="Room light" valueText={shownChoiceText(moodParam, moodOptions)} source={sourceWord(moodParam)}>
                  {moodChoices.length > 0
                    ? choiceSelect({
                        label: "Room light",
                        nodeId: roomNode.nodeId,
                        dest: "lightingMood",
                        options: moodOptions,
                        current: moodParam.value,
                        showCurrent: isSetFromCaseOrPick(moodParam),
                      })
                    : null}
                  {moodParam.pick !== undefined ? keepSwitch("Room light", roomNode, moodParam) : null}
                </Line>
              );
            })()}
            {(() => {
              const finishParam = roomNode.params.find((candidate) => candidate.dest === "finishPreset");
              if (finishParam === undefined) return null;
              const finishChoices = Array.isArray(finishParam.choices)
                ? (finishParam.choices as Array<string | number | boolean>)
                : [];
              const finishOptions = finishChoices.map((choice) => ({ value: choice, label: plainWords(choice) }));
              return (
                <Line
                  label="Decorative variant"
                  valueText={shownChoiceText(finishParam, finishOptions)}
                  source={sourceWord(finishParam)}
                >
                  {finishChoices.length > 0
                    ? choiceSelect({
                        label: "Decorative variant",
                        nodeId: roomNode.nodeId,
                        dest: "finishPreset",
                        options: finishOptions,
                        current: finishParam.value,
                        showCurrent: isSetFromCaseOrPick(finishParam),
                      })
                    : null}
                  {finishParam.pick !== undefined ? keepSwitch("Decorative variant", roomNode, finishParam) : null}
                </Line>
              );
            })()}
          </>
        )}
      </Row>

      <Row title="Equipment" picture={pictureFor(equipmentNodes)}>
        {equipmentNodes.length === 0 ? (
          <Line label="Equipment" valueText="No equipment listed" />
        ) : (
          equipmentNodes.map((candidate) => {
            const subject = candidate.params.find((paramView) => paramView.dest === "subjectId");
            return (
              <Line
                key={candidate.nodeId}
                label="Equipment"
                valueText={plainWords(subject?.value) || "Listed in your case"}
                source="From your case"
              />
            );
          })
        )}
      </Row>
    </section>
  );
}

export function RecipeChecklistRoute(): React.ReactElement {
  const { scenarioId } = useParams();
  if (scenarioId === undefined) {
    return (
      <section aria-label="Check the recipe">
        <Typography.Title level={2}>Check the recipe</Typography.Title>
        <Typography.Paragraph>Open a case to check its recipe.</Typography.Paragraph>
      </section>
    );
  }
  return <RecipeChecklistDetail scenarioId={scenarioId} />;
}
