import type {
  RecipeGraph,
  RecipeNode,
  RecipeParamView,
  RecipeParamWriteResponse,
} from "@openclinxr/factory-station-core/recipe-graph";
import {
  HAIR_COLOURS,
  HAIR_LABELS,
  hairAudienceGroupFor,
  hairStylesOfferedTo,
} from "@openclinxr/factory-stations/hair-menu";
import { Button, InputNumber, Select, Spin, Switch, Tag, Typography } from "antd";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router";
import { parseRoomLayoutPlan, RoomLayoutPanel } from "./room-layout-panel.js";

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

/**
 * G1: hair words come from the one station label table (HAIR_LABELS in
 * hair_generate/menu.ts): style ids and colour names/material hexes label
 * through it, never a local list. A saved value with no entry there is an
 * old MakeHuman style or fixed hex — shown as "Choose again", not mapped.
 */
const HAIR_STYLE_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  HAIR_LABELS.styles.map((s) => [s.id, s.label]),
);
const HAIR_COLOUR_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  [...HAIR_LABELS.colours].reverse().map((c) => [c.materialHex, c.label]),
);

function stationStyleLabel(value: unknown): string | undefined {
  return typeof value === "string" ? HAIR_STYLE_LABELS[value] : undefined;
}

function stationColourLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const byHex = HAIR_COLOUR_LABELS[value.trim().toLowerCase()];
  if (byHex !== undefined) return byHex;
  const normalized = value.trim().toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ");
  return HAIR_COLOURS.find((c) => c.name === normalized)?.label;
}

/** Station-menu hair options for this person (group by age+sex; no grey for children). */
function hairOptionsFor(phenotype: Record<string, unknown>): {
  styleOptions: ChoiceOptionLike[];
  colourOptions: ChoiceOptionLike[];
} {
  const age = typeof phenotype["age"] === "number" ? phenotype["age"] : undefined;
  const sexText = typeof phenotype["sex"] === "string" ? phenotype["sex"] : phenotype["gender_presentation"];
  const sex =
    typeof sexText === "string" && sexText.toLowerCase().includes("female")
      ? "female"
      : typeof sexText === "string" && sexText.toLowerCase().includes("male")
        ? "male"
        : undefined;
  const styles =
    age !== undefined && sex !== undefined
      ? hairStylesOfferedTo(hairAudienceGroupFor(age, sex))
      : HAIR_COLOURS.length > 0
        ? null
        : null;
  return {
    styleOptions: (styles ?? HAIR_LABELS.styles.map((s) => ({ id: s.id, label: s.label }))).map((s) => ({
      value: s.id,
      label: s.label,
    })),
    colourOptions: HAIR_COLOURS.filter((c) => c.name !== "gray" && !(age !== undefined && age < 18 && c.greyFamily)).map(
      (c) => ({ value: c.name, label: c.label }),
    ),
  };
}

const BUILD_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "slender", label: "Slim" },
  { value: "average", label: "Average" },
  { value: "athletic", label: "Athletic" },
  { value: "heavy", label: "Heavy" },
];

/**
 * F2c-6: one plain-words label per garment token (the .mhclo basename the
 * choices offer). Every garment in the provider-cache choice lists has an
 * entry here — a test checks the table against the choice lists and the
 * cache on disk. Tokens whose file path resolves to a .mhclo basename
 * read through the same table.
 */
export const GARMENT_LABELS: Record<string, string> = {
  cargo_pants: "Cargo trousers",
  Scrub_Pants: "Scrub trousers",
  Scrub_Shirt: "Scrub top",
  // G1: crudegown's plain name in GARMENTS_BY_FILE is "Long dress" (the
  // real hospital gown is built by the gown fit step from library cloth).
  crudegown: "Long dress",
  hospital_gown: "Hospital gown",
  crudelabcoatopen: "Lab coat",
  male_crude_labcoatop: "Lab coat",
  culturalibre_male_boots: "Boots",
  "elvs_crude_t-shirt_male": "T-shirt",
  elvs_jeans_bootcut: "Bootcut jeans",
  elvs_jeans_straight_leg: "Straight-leg jeans",
  elvs_male_trouser: "Trousers",
  mindfront_male_trousers_1: "Trousers 1",
  mindfront_male_trousers_2: "Trousers 2",
  namuhekam_male_polo_shirt: "Polo shirt",
  punkduck_female_tight_jeans: "Tight jeans",
  punkduck_male_classic_jeans: "Classic jeans",
  "toigo_basic_tucked_t-shirt": "T-shirt",
  toigo_fisherman_sweater: "Sweater",
  toigo_flats: "Flats",
  toigo_mj_cloth_shoes: "Cloth shoes",
  toigo_wool_pants: "Wool trousers",
};

/**
 * F2c-6: room light and decorative variant are different choices that share
 * station tokens (clinic_day, evening_calm), so each line labels its own
 * tokens in its own words — the same token never reads the same for both.
 */
export const ROOM_LIGHT_LABELS: Record<string, string> = {
  ed_exam_bright: "Bright exam light",
  clinic_day: "Bright clinic daylight",
  evening_calm: "Calm evening light",
};

export const ROOM_FINISH_LABELS: Record<string, string> = {
  peds_calm: "Calm children's ward",
  clinic_day: "Bright clinic finish",
  evening_calm: "Warm evening finish",
  ward_photo: "Photo ward finish",
};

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
  const hairColour = stationColourLabel(text);
  if (hairColour !== undefined) return hairColour;
  const hairStyle = stationStyleLabel(text);
  if (hairStyle !== undefined) return hairStyle;
  const build = BUILD_OPTIONS.find((option) => option.value === text);
  if (build !== undefined) return build.label;
  // Garment tokens (F2c-6): the one label table, by token or by the
  // basename of a resolved .mhclo path.
  const garmentToken = text
    .split("/")
    .filter((part) => part.length > 0)
    .at(-1)
    ?.replace(/\.mhclo$/i, "");
  if (garmentToken !== undefined && GARMENT_LABELS[garmentToken] !== undefined) return GARMENT_LABELS[garmentToken] as string;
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

type PictureView = "front" | "face" | "head_three_quarter" | "interior";

/** G2-3: a picture that cannot be made says so in the row instead of a broken image. */
function PictureImage({ src }: { src: string }): React.ReactElement {
  const [failed, setFailed] = useState(false);
  if (failed) return <Typography.Text type="secondary">Picture could not be made</Typography.Text>;
  return (
    <img
      alt="Built preview"
      src={src}
      onError={() => setFailed(true)}
      style={{ width: 180, height: 180, objectFit: "contain", background: "#f5f7f8", borderRadius: 8 }}
    />
  );
}

function pictureFor(nodes: readonly RecipeNode[], view: PictureView = "front"): React.ReactElement | null {
  for (const candidate of nodes) {
    const glb = candidate.outputs.find((output) => output.exists && output.kind === "glb");
    if (glb !== undefined) {
      return <PictureImage src={`/api/recipe/still?path=${encodeURIComponent(glb.resolvedPath)}&view=${view}`} />;
    }
  }
  for (const candidate of nodes) {
    const image = candidate.outputs.find((output) => output.exists && output.kind === "image");
    if (image !== undefined) {
      return <PictureImage src={`/api/recipe/file?path=${encodeURIComponent(image.resolvedPath)}`} />;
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

/** One open item as the server returns it (F2c-1): same allow-list, choices
 * and filters as the draft, computed server-side in buildOpenItems. */
export type RecipeOpenItemLike = {
  targetId: string;
  stepId: string;
  param: string;
  choices?: Array<string | number | boolean>;
  numeric?: { min: number; max: number };
};

export type RecipeOpenItemsLike = {
  open: RecipeOpenItemLike[];
  nothingToChoose: RecipeOpenItemLike[];
};

/**
 * F2c-1: the words for an unset line come from the server's open items
 * only — open means "Not set yet", nothing-to-choose means "Nothing to
 * choose yet". Before the server list loads (or when it is unavailable),
 * an unset line reads "Not set yet" and the button stays usable; there is
 * no second page-side rule.
 */
function unsetWordFor(
  openItems: RecipeOpenItemsLike | null,
  targetId: string,
  stepId: string,
  param: string,
): string {
  if (openItems === null) return "Not set yet";
  const isNothing = openItems.nothingToChoose.some(
    (item) => item.targetId === targetId && item.stepId === stepId && item.param === param,
  );
  return isNothing ? "Nothing to choose yet" : "Not set yet";
}

function shownChoiceTextFor(
  param: RecipeParamView | undefined,
  options: readonly ChoiceOptionLike[],
  openItems: RecipeOpenItemsLike | null,
  targetId: string,
  stepId: string,
  paramName: string,
): string {
  if (!isSetFromCaseOrPick(param)) return unsetWordFor(openItems, targetId, stepId, paramName);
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

type LiveRunNode = { status: string; error?: string };

/** G1: plain failure words from a node's last run log tail. */
function plainFailureOf(node: RecipeNode): string {
  const tail = node.state.lastRun?.logTail ?? "";
  const lines = tail.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
  const pick = [...lines].reverse().find((l) => /refusing|failed|error|not found|missing/i.test(l));
  return pick ?? node.state.reason;
}

/** G2-5c: a skipped follower's stored error ("X did not work, so this step
 * stopped.") shown plainly under the Did-not-work prefix, never raw. */
function plainSkippedReason(error: string | undefined): string {
  if (error === undefined || error.length === 0) return "Stopped because an earlier step did not work.";
  const cleaned = error.replace(/,?\s*so this step stopped\.?$/i, "").trim();
  return cleaned.endsWith(".") ? cleaned : `${cleaned}.`;
}

/**
 * G1 per-row build state: Waiting / Building / Built /
 * Did not work: <plain reason> / Picture is old, build again.
 * Live run status wins while it runs; otherwise the graph's own node
 * states (stamps on disk, so they survive a page close and a restart).
 */
function buildStateText(
  nodes: readonly RecipeNode[],
  live: Readonly<Record<string, LiveRunNode>>,
): string {
  for (const node of nodes) {
    const run = live[node.nodeId];
    if (run?.status === "running") return "Building";
  }
  // K2-7: a finished build (every row node cached on disk) is never hidden
  // behind a later stopped attempt (e.g. a server restart orphaned the
  // newest persisted run): the row stays Built and says the later attempt
  // stopped, instead of reading "Did not work" over finished pictures.
  const graphBuilt = nodes.length > 0 && nodes.every((n) => n.state.kind === "cached");
  for (const node of nodes) {
    const run = live[node.nodeId];
    if (run?.status === "failed" || run?.status === "skipped") {
      if (graphBuilt) return "Built — a later attempt stopped";
      return run.status === "failed"
        ? `Did not work: ${run.error ?? "the build did not finish"}`
        : `Did not work: ${plainSkippedReason(run.error)}`;
    }
  }
  if (nodes.some((n) => n.state.kind === "failed")) {
    const failed = nodes.find((n) => n.state.kind === "failed") as RecipeNode;
    return `Did not work: ${plainFailureOf(failed)}`;
  }
  if (nodes.some((n) => n.state.kind === "unavailable")) {
    const unavailable = nodes.find((n) => n.state.kind === "unavailable") as RecipeNode;
    return unavailable.state.reason;
  }
  if (nodes.some((n) => n.state.kind === "stale")) return "Picture is old, build again";
  if (nodes.some((n) => n.state.kind === "missing")) return "Waiting";
  return nodes.length === 0 ? "Waiting" : "Built";
}

/** G1: expected minutes from earlier runs' recorded seconds. */
function expectedMinutesText(nodes: readonly RecipeNode[]): string | undefined {
  const seconds = nodes.reduce((sum, n) => sum + (n.state.lastRun?.seconds ?? 0), 0);
  if (seconds < 30) return undefined;
  const minutes = Math.max(1, Math.round(seconds / 60));
  return `About ${minutes} minute${minutes === 1 ? "" : "s"} last time`;
}

function Row({
  title,
  picture,
  status,
  children,
}: {
  title: string;
  picture: React.ReactElement | null;
  status?: string | undefined;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <section aria-label={title} style={{ border: "1px solid #d9d9d9", borderRadius: 10, padding: 16, marginBottom: 14, background: "#fff" }}>
      <Typography.Title level={3} style={{ marginTop: 0 }}>{title}</Typography.Title>
      {status !== undefined ? (
        <div role="status" style={{ marginBottom: 8 }}>
          <Tag>{status}</Tag>
        </div>
      ) : null}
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
  // F2c-1: the server's open items for this case (draft status response).
  // Null until loaded or when the server could not compute them.
  const [openItems, setOpenItems] = useState<RecipeOpenItemsLike | null>(null);
  const [busy, setBusy] = useState(false);
  const [drafting, setDrafting] = useState(false);
  const [draftApplied, setDraftApplied] = useState<number | null>(null);
  // G1: live build state by nodeId (resumed from the server's persisted
  // latest run on load, so closing/reopening the page loses nothing).
  const [liveNodes, setLiveNodes] = useState<Record<string, LiveRunNode>>({});
  const [building, setBuilding] = useState(false);
  const graphRef = useRef<RecipeGraph | null>(null);
  const draftStatusRequest = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const replaceGraph = useCallback((next: RecipeGraph): void => {
    graphRef.current = next;
    setGraph(next);
    setError(null);
  }, []);

  /**
   * F2c-1: draft status + open items from the server. On the initial load a
   * failure reads as not configured (previous behaviour); a later refresh
   * failure keeps the last known lists rather than blanking the page.
   */
  const refreshDraftStatus = useCallback(
    async (initial: boolean): Promise<void> => {
      const request = ++draftStatusRequest.current;
      try {
        const status = await fetchJson<{
          configured: boolean;
          open?: RecipeOpenItemLike[] | null;
          nothingToChoose?: RecipeOpenItemLike[] | null;
        }>(`/api/recipe/${scenarioId}/draft`);
        // An older, slower reply must not replace a newer list.
        if (request !== draftStatusRequest.current) return;
        setDraftConfigured(status.configured);
        setOpenItems(
          Array.isArray(status.open)
            ? { open: status.open, nothingToChoose: Array.isArray(status.nothingToChoose) ? status.nothingToChoose : [] }
            : null,
        );
      } catch {
        if (initial && request === draftStatusRequest.current) {
          setDraftConfigured(false);
          setOpenItems(null);
        }
      }
    },
    [scenarioId],
  );

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const [next] = await Promise.all([
          fetchJson<RecipeGraph>(`/api/recipe/${scenarioId}/graph`),
          refreshDraftStatus(true),
        ]);
        if (cancelled) return;
        replaceGraph(next);
      } catch (err: unknown) {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [scenarioId, replaceGraph, refreshDraftStatus]);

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
        await refreshDraftStatus(false);
      } catch (err: unknown) {
        setDraftError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [scenarioId, replaceGraph, refreshDraftStatus],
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
      await refreshDraftStatus(false);
    } catch (err: unknown) {
      setDraftError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      setDrafting(false);
    }
  }, [scenarioId, replaceGraph, refreshDraftStatus]);

  type RunResponse = {
    runId: string;
    status: string;
    nodes: Array<{ nodeId: string; status: string; error?: string }>;
  };

  const applyRunToLive = useCallback((run: RunResponse): void => {
    const next: Record<string, LiveRunNode> = {};
    for (const n of run.nodes) next[n.nodeId] = { status: n.status, ...(n.error !== undefined ? { error: n.error } : {}) };
    setLiveNodes(next);
  }, []);

  const pollRun = useCallback(
    async (runId: string): Promise<RunResponse> => {
      for (;;) {
        const run = await fetchJson<RunResponse>(`/api/recipe/${scenarioId}/run/${runId}`);
        if (!mountedRef.current) return run;
        applyRunToLive(run);
        if (run.status !== "running") return run;
        await new Promise((r) => setTimeout(r, 2000));
      }
    },
    [scenarioId, applyRunToLive],
  );

  const refreshGraph = useCallback(async (): Promise<void> => {
    try {
      replaceGraph(await fetchJson<RecipeGraph>(`/api/recipe/${scenarioId}/graph`));
    } catch {
      /* keep the last graph; the next poll or write refreshes it */
    }
  }, [scenarioId, replaceGraph]);

  /**
   * G1: resume a build already running server-side (page closed/reopened,
   * or server restarted — the persisted latest run is the record).
   */
  const resumeLatestRun = useCallback(async (): Promise<void> => {
    try {
      const latest = await fetchJson<RunResponse>(`/api/recipe/${scenarioId}/run/latest`);
      applyRunToLive(latest);
      if (latest.status === "running") {
        setBuilding(true);
        try {
          await pollRun(latest.runId);
          await refreshGraph();
        } finally {
          if (mountedRef.current) setBuilding(false);
        }
      }
    } catch {
      /* no run yet */
    }
  }, [scenarioId, applyRunToLive, pollRun, refreshGraph]);

  useEffect(() => {
    void resumeLatestRun();
  }, [resumeLatestRun]);

  /**
   * G1+G2-5b: Build the patient and room — ONE server-side run covering
   * every actor entry (mpfb_bake downstream closure) plus the room entry.
   * The page only follows that run: closing it never stops the build or
   * skips the room, and reopening resumes via resumeLatestRun. The server
   * reuses unchanged nodes by hash, so a hair-colour change rebuilds only
   * the hair node.
   */
  const buildPatientAndRoom = useCallback(async (): Promise<void> => {
    const current = graphRef.current;
    if (current === null || building) return;
    const entries: string[] = [];
    const seenActors = new Set<string>();
    for (const node of current.nodes) {
      if (node.stepId === "mpfb_bake" && node.actorId !== undefined && !seenActors.has(node.actorId)) {
        seenActors.add(node.actorId);
        entries.push(node.nodeId);
      }
    }
    // LAY1: plan the room before building it (saved cases carry a layout node).
    const layout = current.nodes.find((candidate) => candidate.stepId === "room_layout");
    if (layout !== undefined) entries.push(layout.nodeId);
    const room = current.nodes.find((candidate) => candidate.stepId === "room_chain") ?? current.nodes.find((candidate) => candidate.family === "room");
    if (room !== undefined) entries.push(room.nodeId);
    if (entries.length === 0) return;
    setBuilding(true);
    setDraftError(null);
    try {
      const started = await fetchJson<{ runId: string }>(`/api/recipe/${scenarioId}/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ nodeIds: entries }),
      });
      await pollRun(started.runId);
      await refreshGraph();
    } catch (err: unknown) {
      if (mountedRef.current) setDraftError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mountedRef.current) setBuilding(false);
    }
  }, [building, scenarioId, pollRun, refreshGraph]);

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
  // F2c-1: only the server's open list decides this — no page-side count.
  const nothingLeftToFill = openItems !== null && openItems.open.length === 0;
  const isNothingToChoose = (targetId: string, stepId: string, param: string): boolean =>
    openItems?.nothingToChoose.some((item) => item.targetId === targetId && item.stepId === stepId && item.param === param) ?? false;

  const choiceSelect = (input: {
    /** Long label for the aria-label only (carries the person group when there are several). */
    label: string;
    /** Plain field words for the visible placeholder (F2c-6). */
    placeholderLabel: string;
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
        placeholder={`Change ${input.placeholderLabel.toLowerCase()}`}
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

  // G2: the Patient picture is the finished person (eye-texture GLB), not the
  // bake-stage GLB whose sweater hem still gaps over the jeans pre-refit.
  const patientPictureNodes = [
    ...actorIds.flatMap((actorId) =>
      [nodeOf(graph, actorId, "eye_texture")].filter((n): n is RecipeNode => n !== undefined),
    ),
    ...actorIds.flatMap((actorId) => graph.nodes.filter((candidate) => candidate.actorId === actorId)),
  ];
  const roomNode = graph.nodes.find((candidate) => candidate.stepId === "room_chain") ?? graph.nodes.find((candidate) => candidate.family === "room");
  const layoutNode = graph.nodes.find((candidate) => candidate.stepId === "room_layout");
  const layoutPlan = parseRoomLayoutPlan(layoutNode);
  const equipmentNodes = graph.nodes.filter((candidate) => candidate.family === "equipment");
  // G1 per-row build states + expected minutes from earlier runs.
  const rowNodesFor = (stepIds: readonly string[]): RecipeNode[] =>
    graph.nodes.filter((candidate) => stepIds.includes(candidate.stepId));
  const statusFor = (stepIds: readonly string[]): string => {
    const nodes = rowNodesFor(stepIds);
    const expected = expectedMinutesText(nodes);
    const text = buildStateText(nodes, liveNodes);
    return expected !== undefined && (text === "Waiting" || text === "Picture is old, build again" || text === "Building")
      ? `${text} · ${expected}`
      : text;
  };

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
        <Button type="primary" disabled={building || busy} onClick={() => void buildPatientAndRoom()}>
          Build the patient and room
        </Button>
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

      <Row title="Patient" picture={pictureFor(patientPictureNodes)} status={statusFor(["mpfb_bake"])}>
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
          // Case build tokens (average_adult, slender_child, ...) read
          // through the plain build answers; never show the raw token.
          const buildAnswer =
            buildValue !== undefined && BUILD_OPTIONS.some((o) => o.value === buildValue)
              ? buildValue
              : buildValue?.includes("slender") || buildValue?.includes("slim")
                ? "slender"
                : buildValue?.includes("athletic")
                  ? "athletic"
                  : buildValue?.includes("heavy")
                    ? "heavy"
                    : buildValue?.includes("average")
                      ? "average"
                      : buildValue;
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
                    ? (labelForChoice(BUILD_OPTIONS, buildAnswer) ?? plainWords(buildAnswer))
                    : unsetWordFor(openItems, actorId, "mpfb_bake", "build")
                }
                source={buildParam?.pick !== undefined ? sourceWord(buildParam) : buildValue !== undefined ? "From your case" : undefined}
              >
                {buildParam?.pick !== undefined && bakeNode !== undefined ? (
                  <>
                    <Select
                      aria-label={`Edit ${prefixFor(actorId)}Build`}
                      placeholder="Change build"
                      style={{ minWidth: 180 }}
                      value={buildAnswer ?? null}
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
                    value={buildAnswer ?? null}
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
        status={statusFor(["case_skin", "eye_texture", "skin_high"])}
        picture={pictureFor(actorIds.flatMap((actorId) => [nodeOf(graph, actorId, "eye_texture"), nodeOf(graph, actorId, "case_skin")].filter((n): n is RecipeNode => n !== undefined)), "head_three_quarter")}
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
                valueText={shownChoiceTextFor(skinParam, skinOptions, openItems, actorId, "mpfb_bake", "skin_tone")}
                source={sourceWord(skinParam)}
              >
                {skinNode !== undefined && skinParam !== undefined && !isNothingToChoose(actorId, "mpfb_bake", "skin_tone") ? (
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
                valueText={shownChoiceTextFor(eyeParam, eyeOptions, openItems, actorId, "eye_texture", "colour")}
                source={sourceWord(eyeParam)}
              >
                {eyeNode !== undefined && eyeParam !== undefined && eyeChoices.length > 0
                  ? choiceSelect({
                      label: `${prefixFor(actorId)}Eye colour`,
                      placeholderLabel: "Eye colour",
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
        status={statusFor(["strand_hair"])}
        picture={pictureFor(actorIds.flatMap((actorId) => [nodeOf(graph, actorId, "strand_hair"), nodeOf(graph, actorId, "eye_texture")].filter((n): n is RecipeNode => n !== undefined)), "head_three_quarter")}
      >
        {actorIds.map((actorId) => {
          const phenotype = phenotypeOf(graph, actorId);
          // G1: style/colour live on the strand (hair_generate) node for a
          // supplied person; the legacy bake hair_style is only a fallback
          // for hand-built cast graphs in older tests.
          const strandNode = nodeOf(graph, actorId, "strand_hair");
          const bakeNode = nodeOf(graph, actorId, "mpfb_bake");
          const styleParam = paramOf(graph, actorId, "strand_hair", "style-id") ?? paramOf(graph, actorId, "mpfb_bake", "hair_style");
          const styleNode = strandNode?.params.some((p) => p.dest === "style-id") ? strandNode : bakeNode;
          const colourParam = paramOf(graph, actorId, "strand_hair", "colour");
          const colourNode = strandNode;
          const caseHairStyle = typeof phenotype["hair_style"] === "string" ? phenotype["hair_style"] : undefined;
          const caseHairColour = typeof phenotype["hair_color"] === "string" ? phenotype["hair_color"] : undefined;
          const station = hairOptionsFor(phenotype);
          const styleChoices = Array.isArray(styleParam?.choices) ? (styleParam?.choices as Array<string | number | boolean>) : [];
          const colourChoices = Array.isArray(colourParam?.choices) ? (colourParam?.choices as Array<string | number | boolean>) : [];
          const styleOptions: ChoiceOptionLike[] =
            styleChoices.length > 0
              ? styleChoices.map((choice) => ({ value: choice, label: stationStyleLabel(choice) ?? plainWords(choice) }))
              : station.styleOptions;
          const colourOptions: ChoiceOptionLike[] =
            colourChoices.length > 0
              ? colourChoices.map((choice) => ({ value: choice, label: stationColourLabel(choice) ?? plainWords(choice) }))
              : station.colourOptions;
          const styleValueText =
            styleParam?.chooseAgain === true
              ? "Choose again"
              : isSetFromCaseOrPick(styleParam)
                ? (labelForChoice(styleOptions, styleParam?.value) ?? stationStyleLabel(styleParam?.value) ?? plainWords(styleParam?.value))
                : caseHairStyle !== undefined
                  ? (stationStyleLabel(caseHairStyle) ?? "Choose again")
                  : shownChoiceTextFor(styleParam, styleOptions, openItems, actorId, "strand_hair", "style-id");
          const colourValueText =
            colourParam?.chooseAgain === true
              ? "Choose again"
              : isSetFromCaseOrPick(colourParam)
                ? (labelForChoice(colourOptions, colourParam?.value) ?? stationColourLabel(colourParam?.value) ?? plainWords(colourParam?.value))
                : caseHairColour !== undefined && colourParam?.pick === undefined
                  ? (stationColourLabel(caseHairColour) ?? "Choose again")
                  : shownChoiceTextFor(colourParam, colourOptions, openItems, actorId, "strand_hair", "colour");
          const styleDest = styleParam?.dest ?? "style-id";
          return (
            <div key={actorId}>
              {groupHeading(actorId)}
              <Line
                label="Hair style"
                valueText={styleValueText}
                source={styleParam?.chooseAgain === true ? undefined : sourceWord(styleParam) ?? (caseHairStyle !== undefined && stationStyleLabel(caseHairStyle) !== undefined ? "From your case" : undefined)}
              >
                {styleNode !== undefined && styleParam !== undefined && styleOptions.length > 0 ? (
                  <>
                    {choiceSelect({
                      label: `${prefixFor(actorId)}Hair style`,
                      placeholderLabel: "Hair style",
                      nodeId: styleNode.nodeId,
                      dest: styleDest,
                      options: styleOptions,
                      current: styleParam.chooseAgain === true ? caseHairStyle : styleParam.value,
                      showCurrent: styleParam.chooseAgain !== true && isSetFromCaseOrPick(styleParam),
                    })}
                    {styleParam.pick !== undefined ? keepSwitch(`${prefixFor(actorId)}Hair style`, styleNode, styleParam) : null}
                  </>
                ) : null}
              </Line>
              <Line
                label="Hair colour"
                valueText={colourValueText}
                source={colourParam?.chooseAgain === true ? undefined : sourceWord(colourParam) ?? (caseHairColour !== undefined && stationColourLabel(caseHairColour) !== undefined ? "From your case" : undefined)}
              >
                {colourNode !== undefined && colourParam !== undefined && colourOptions.length > 0 ? (
                  <>
                    {choiceSelect({
                      label: `${prefixFor(actorId)}Hair colour`,
                      placeholderLabel: "Hair colour",
                      nodeId: colourNode.nodeId,
                      dest: "colour",
                      options: colourOptions,
                      current: colourParam.chooseAgain === true ? caseHairColour : colourParam.value,
                      showCurrent: colourParam.chooseAgain !== true && isSetFromCaseOrPick(colourParam),
                    })}
                    {colourParam.pick !== undefined ? keepSwitch(`${prefixFor(actorId)}Hair colour`, colourNode, colourParam) : null}
                  </>
                ) : null}
              </Line>
            </div>
          );
        })}
      </Row>

      <Row
        title="Clothes"
        status={statusFor(["gown_fit", "garment_refit"])}
        picture={pictureFor(actorIds.flatMap((actorId) => [nodeOf(graph, actorId, "garment_refit")].filter((n): n is RecipeNode => n !== undefined)))}
      >
        {actorIds.map((actorId) => {
          const bakeNode = nodeOf(graph, actorId, "mpfb_bake");
          const clothesLine = (label: string, dest: string): React.ReactElement => {
            const garmentParam = paramOf(graph, actorId, "mpfb_bake", dest);
            const garmentChoices = Array.isArray(garmentParam?.choices)
              ? (garmentParam.choices as Array<string | number | boolean>)
              : [];
            // G1: labels come from GARMENTS_BY_FILE via the compiled
            // param's choiceLabels; plainWords is only the legacy fallback.
            const garmentOptions = garmentChoices.map((choice) => ({
              value: choice,
              label: garmentParam?.choiceLabels?.[String(choice)] ?? plainWords(choice),
            }));
            return (
              <Line
                label={label}
                valueText={shownChoiceTextFor(garmentParam, garmentOptions, openItems, actorId, "mpfb_bake", dest)}
                source={sourceWord(garmentParam)}
              >
                {bakeNode !== undefined && garmentParam !== undefined && garmentChoices.length > 0 && !isNothingToChoose(actorId, "mpfb_bake", dest) ? (
                  <>
                    {choiceSelect({
                      label: `${prefixFor(actorId)}${label}`,
                      placeholderLabel: label,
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

      <Row title="Room" picture={pictureFor(roomNode === undefined ? [] : [roomNode], "interior")} status={statusFor(["room_chain"])}>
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
              valueText={shownChoiceTextFor(roomNode.params.find((candidate) => candidate.dest === "seed"), [], openItems, "room", "room_chain", "seed")}
              source={sourceWord(roomNode.params.find((candidate) => candidate.dest === "seed"))}
            >
              {(() => {
                const seedParam = roomNode.params.find((candidate) => candidate.dest === "seed");
                // F2c-2: the box shows the current value also when it comes
                // from the case (origin case), not only from a pick.
                const current = isSetFromCaseOrPick(seedParam) && typeof seedParam?.value === "number" ? seedParam.value : null;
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
              const moodOptions = moodChoices.map((choice) => ({
                value: choice,
                label: ROOM_LIGHT_LABELS[String(choice)] ?? plainWords(choice),
              }));
              return (
                <Line label="Room light" valueText={shownChoiceTextFor(moodParam, moodOptions, openItems, "room", "room_chain", "lightingMood")} source={sourceWord(moodParam)}>
                  {moodChoices.length > 0
                    ? choiceSelect({
                        label: "Room light",
                        placeholderLabel: "Room light",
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
              const finishOptions = finishChoices.map((choice) => ({
                value: choice,
                label: ROOM_FINISH_LABELS[String(choice)] ?? plainWords(choice),
              }));
              return (
                <Line
                  label="Decorative variant"
                  valueText={shownChoiceTextFor(finishParam, finishOptions, openItems, "room", "room_chain", "finishPreset")}
                  source={sourceWord(finishParam)}
                >
                  {finishChoices.length > 0
                    ? choiceSelect({
                        label: "Decorative variant",
                        placeholderLabel: "Decorative variant",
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
            {layoutNode !== undefined && layoutPlan !== undefined ? (
              <RoomLayoutPanel
                plan={layoutPlan}
                layoutNode={layoutNode}
                busy={busy}
                onMove={(itemId, value) => void writeParam(layoutNode.nodeId, `move_${itemId}`, value)}
                onSuggest={(value) => void writeParam(layoutNode.nodeId, "supportSuggestion", value)}
              />
            ) : null}
          </>
        )}
      </Row>

      <Row
        title="Equipment"
        picture={pictureFor(equipmentNodes)}
        status={equipmentNodes.length === 0 ? undefined : buildStateText(equipmentNodes, liveNodes)}
      >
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
