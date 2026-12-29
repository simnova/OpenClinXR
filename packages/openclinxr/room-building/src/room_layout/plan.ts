/**
 * LAY1 room layout planner: deterministic, rule-based, no AI.
 *
 * WHY THIS IS ITS OWN PLANNER (and not tools/openclinxr/staging-solver):
 * the staging solver places people inside a FINISHED room — it reads a live
 * renderer snapshot of an existing room (fixtures, door box, patient
 * support box) and searches camera-visible slots inside it. This step runs
 * BEFORE any room exists: it must choose positions first, then the room
 * width/depth/door around them, and it works from the saved case plus
 * measured GLB sizes alone. The staging solver cannot do that work (its
 * inputs are the finished room), so this planner is a separate pure
 * rectangle solver. What it reuses from the staging solver: the
 * supportSurface vocabulary (bed/stretcher/exam_table/chair/none), the
 * bedside slot idea (a standing clinician/learner in the working strip
 * beside the bed, facing the patient — clinical-slot-templates.ts
 * physician_bedside at 0.62 m across the bed side; here the strip is the
 * sourced 1.10 m bed-side access from working-space.ts), and the standing
 * capsule precedent (0.22 m radius, 0.45 m spacing) as labelled assumptions.
 *
 * Same case + seed + measured sizes + moves = byte-identical plan. The
 * seed only breaks ties between equally good candidate positions.
 */
import {
  ROOM_AREA_TABLE,
  ROOM_TYPE_MAX_STANDARD_INDEX,
  type RoomAreaSourceRow,
  roomAreaRowFor,
  roomTypeForEnvironment,
  STANDARD_ROOM_SIZES,
  WORKING_SPACE_METRES,
  WORKING_SPACE_TABLE,
  type WorkingSpaceSourceRow,
} from "./working-space.js";
import { plannedDoorRefusal } from "./coordinates.js";

export type RoomLayoutSize = {
  widthM: number;
  depthM: number;
  /** Where the size came from (measured GLB path, or our assumption). */
  source: string;
  glbPath?: string;
  /** GLB head-end local axis for a support size (recorded beside the measured sizes; see coordinates.ts). */
  headLocalAxis?: "+x" | "-x" | "+z" | "-z";
  /** GLB front local axis for chair/equipment sizes (same record). */
  frontLocalAxis?: "+x" | "-x" | "+z" | "-z";
};

export type RoomLayoutCaseInput = {
  scenarioId: string;
  seed: number;
  environmentId: string;
  /**
   * The room that is already built (last build's effective size), for the
   * plan-vs-built sentence. `built: false` when nothing is built yet: the
   * size then only supplies ceiling/door figures and no sentence is claimed.
   * Absent field keeps the LAY1 reading (a built room is described).
   */
  builtRoom?: { widthM: number; depthM: number; ceilingHeightM: number; doorWidthM: number; doorHingeX?: number; built?: boolean };
  actors: Array<{
    actorId: string;
    role: string;
    displayName?: string;
    placement?: { supportSurface: string; headingRadians?: number; besideActorId?: string };
  }>;
  equipment: string[];
  learningObjectives: string[];
  /** Measured sizes by key: bed, stretcher, exam_table, chair, bedside-monitor, ecg-cart, iv-pole, person-<actorId>. */
  sizes: Record<string, RoomLayoutSize>;
  /** Recipe pick for the patient's support when the case names none (AI draft or person). */
  supportSuggestion?: string;
  supportSuggestionSource?: "ai" | "person";
  /** Faculty moves keyed by itemId: centre metres from the north-west corner + rotation degrees. */
  moves: Record<string, { x: number; z: number; rotationDeg: number }>;
};

export type RoomLayoutRect = { x: number; z: number; w: number; d: number };

export type RoomLayoutStrip = {
  id: string;
  label: string;
  role: "side" | "foot" | "head" | "front" | "side-clear";
  sourceRowId: string;
  rect: RoomLayoutRect;
};

export type RoomLayoutItemKind = "support" | "chair" | "equipment" | "person" | "learner";

export type RoomLayoutPlacedItem = {
  itemId: string;
  name: string;
  kind: RoomLayoutItemKind;
  supportKind?: string;
  actorId?: string;
  equipmentId?: string;
  centre: { x: number; z: number };
  rotationDeg: number;
  /** CH5: the patient's own seat, or a seat paired with it, where there is no bed: staff work in front of it. */
  workedFromFront?: true;
  /** CH5: when this chair is paired beside another seated actor's chair, that actor's id. */
  besideActorId?: string;
  /** Footprint extents AFTER rotation (what the plan draws). */
  footprint: { w: number; d: number };
  localW: number;
  localD: number;
  sizeSource: string;
  moved: boolean;
  workingSpaces: RoomLayoutStrip[];
};

export type RoomLayoutContentsEntry = {
  itemId: string;
  name: string;
  kind: string;
  /** "no-space": the case names it and its size is known, but no free place was found. */
  status: "placed" | "missing" | "no-space" | "wall-fixture";
  note: string;
  actorId?: string;
  equipmentId?: string;
};

export type RoomLayoutPlan = {
  schema: "openclinxr.room-layout.v1";
  scenarioId: string;
  seed: number;
  environmentId: string;
  roomType: string;
  roomTypeLabel: string;
  status: "planned" | "refused";
  /** Plain sentence naming what does not fit; present only when refused. */
  refusal?: string;
  room: {
    widthM: number;
    depthM: number;
    ceilingHeightM: number;
    standardIndex: number;
    minAreaM2: number;
    door: {
      wall: "south";
      widthM: number;
      /** West edge of the opening, metres from the west wall. */
      hingeX: number;
      swingRect: RoomLayoutRect;
      manoeuvreRect: RoomLayoutRect;
    };
    wallFixtures: Array<{ name: string; wall: "north" | "south" | "west" | "east"; fromM: number; lengthM: number }>;
  };
  /** Plain sentence when the plan and today's built room differ; "" otherwise. */
  differsText: string;
  items: RoomLayoutPlacedItem[];
  contents: RoomLayoutContentsEntry[];
  /** Required learner actions, verbatim from the case (never invented). */
  learnerActions: string[];
  problems: string[];
  workingSpaceTable: readonly WorkingSpaceSourceRow[];
  roomAreaTable: readonly RoomAreaSourceRow[];
};

const M = WORKING_SPACE_METRES;

const ROLE_WORDS: Record<string, string> = {
  patient: "Patient",
  family: "Relative",
  nurse: "Nurse",
  physician: "Doctor",
  consultant: "Consultant",
  interpreter: "Interpreter",
  medical_assistant: "Medical assistant",
  respiratory_therapist: "Respiratory therapist",
  system: "System",
};

const SUPPORT_WORDS: Record<string, string> = {
  bed: "Bed",
  stretcher: "Trolley",
  exam_table: "Exam table",
};

const EQUIPMENT_NAMES: Record<string, string> = {
  "bedside-monitor": "Monitor",
  "ecg-cart": "ECG cart",
  "iv-pole": "IV pole",
};

function actorName(actor: RoomLayoutCaseInput["actors"][number]): string {
  return actor.displayName ?? ROLE_WORDS[actor.role] ?? actor.role;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Rotate a local (u,v) offset by 0/90/180/270 degrees into plan (x,z). Local +z is the item's front. */
function rotateOffset(u: number, v: number, rotationDeg: number): { x: number; z: number } {
  const rot = ((rotationDeg % 360) + 360) % 360;
  if (rot === 90) return { x: -v, z: u };
  if (rot === 180) return { x: -u, z: -v };
  if (rot === 270) return { x: v, z: -u };
  return { x: u, z: v };
}

function footprintExtents(localW: number, localD: number, rotationDeg: number): { w: number; d: number } {
  const rot = ((rotationDeg % 360) + 360) % 360;
  return rot === 90 || rot === 270 ? { w: localD, d: localW } : { w: localW, d: localD };
}

function footprintRect(centre: { x: number; z: number }, localW: number, localD: number, rotationDeg: number): RoomLayoutRect {
  const ext = footprintExtents(localW, localD, rotationDeg);
  return { x: centre.x - ext.w / 2, z: centre.z - ext.d / 2, w: ext.w, d: ext.d };
}

/** Axis-aligned rect of a local-frame rect (u0,v0)-(u1,v1) rotated about the item centre. */
function localRectToPlan(
  centre: { x: number; z: number },
  u0: number,
  v0: number,
  u1: number,
  v1: number,
  rotationDeg: number,
): RoomLayoutRect {
  const corners = [
    rotateOffset(u0, v0, rotationDeg),
    rotateOffset(u1, v0, rotationDeg),
    rotateOffset(u0, v1, rotationDeg),
    rotateOffset(u1, v1, rotationDeg),
  ];
  const xs = corners.map((c) => centre.x + c.x);
  const zs = corners.map((c) => centre.z + c.z);
  const minX = Math.min(...xs);
  const minZ = Math.min(...zs);
  return { x: round3(minX), z: round3(minZ), w: round3(Math.max(...xs) - minX), d: round3(Math.max(...zs) - minZ) };
}

export function deriveWorkingSpaces(input: {
  kind: RoomLayoutItemKind;
  supportKind?: string;
  centre: { x: number; z: number };
  localW: number;
  localD: number;
  rotationDeg: number;
}): RoomLayoutStrip[] {
  const { kind, centre, localW: w, localD: d, rotationDeg: rot } = input;
  const strips: RoomLayoutStrip[] = [];
  const add = (id: string, label: string, role: RoomLayoutStrip["role"], sourceRowId: string, u0: number, v0: number, u1: number, v1: number): void => {
    strips.push({ id, label, role, sourceRowId, rect: localRectToPlan(centre, u0, v0, u1, v1, rot) });
  };
  if (kind === "support") {
    const sideM = M.bedSideAccessM;
    const noun = input.supportKind === "stretcher" ? "trolley" : input.supportKind === "exam_table" ? "exam table" : "bed";
    const sideRow = input.supportKind === "bed" ? "bed-side-access" : "trolley-side-access";
    add("side-north", `Staff space beside the ${noun}`, "side", sideRow, -w / 2, -d / 2 - sideM, w / 2, -d / 2);
    add("side-south", `Staff space beside the ${noun}`, "side", sideRow, -w / 2, d / 2, w / 2, d / 2 + sideM);
    add("foot", `Clear space at the foot of the ${noun}`, "foot", "foot-clear", w / 2, -d / 2, w / 2 + M.footClearM, d / 2);
    add("head", `Clear space at the head of the ${noun}`, "head", "head-access", -w / 2 - M.headAccessM, -d / 2, -w / 2, d / 2);
    return strips;
  }
  if (kind === "chair") {
    const span = Math.min(w, M.clearFloorFrontSpanM);
    add("front", "Clear floor space in front of the chair", "front", "clear-floor-front", -span / 2, d / 2, span / 2, d / 2 + M.clearFloorFrontDepthM);
    add("side-west", "Clear space at the side of the chair", "side-clear", "chair-side-clear", -w / 2 - M.chairSideClearM, -d / 2, -w / 2, d / 2);
    add("side-east", "Clear space at the side of the chair", "side-clear", "chair-side-clear", w / 2, -d / 2, w / 2 + M.chairSideClearM, d / 2);
    return strips;
  }
  if (kind === "equipment") {
    const span = Math.min(w, M.clearFloorFrontSpanM);
    add("front", "Clear floor space in front of the equipment", "front", "clear-floor-front", -span / 2, d / 2, span / 2, d / 2 + M.clearFloorFrontDepthM);
    add("side-west", "Clear space at the side of the equipment", "side-clear", "equipment-side-clear", -w / 2 - M.equipmentSideClearM, -d / 2, -w / 2, d / 2);
    add("side-east", "Clear space at the side of the equipment", "side-clear", "equipment-side-clear", w / 2, -d / 2, w / 2 + M.equipmentSideClearM, d / 2);
    return strips;
  }
  return strips;
}

function rectsOverlap(a: RoomLayoutRect, b: RoomLayoutRect, eps = 0.001): boolean {
  return a.x < b.x + b.w - eps && a.x + a.w > b.x + eps && a.z < b.z + b.d - eps && a.z + a.d > b.z + eps;
}

function rectInsideRoom(r: RoomLayoutRect, widthM: number, depthM: number): boolean {
  return r.x >= -0.001 && r.z >= -0.001 && r.x + r.w <= widthM + 0.001 && r.z + r.d <= depthM + 0.001;
}

function sideWord(strip: RoomLayoutRect, centre: { x: number; z: number }): string {
  const dx = strip.x + strip.w / 2 - centre.x;
  const dz = strip.z + strip.d / 2 - centre.z;
  if (Math.abs(dz) >= Math.abs(dx)) return dz < 0 ? "north" : "south";
  return dx < 0 ? "west" : "east";
}

function wallWord(strip: RoomLayoutRect, widthM: number, depthM: number): string {
  if (strip.x < -0.001) return "west";
  if (strip.z < -0.001) return "north";
  if (strip.x + strip.w > widthM + 0.001) return "east";
  if (strip.z + strip.d > depthM + 0.001) return "south";
  return "nearest";
}

/**
 * The strips beside a bed are where clinicians and the learner work, so standing there is not a clash.
 * CH5: so is the floor in front of a patient who sits on a chair (and of the
 * relative beside them). Any other chair keeps its front clear, and all chairs
 * keep their sides clear, except between paired chairs, handled separately.
 */
function isStaffStandingSpace(
  standing: RoomLayoutItemKind,
  owner: { kind: RoomLayoutItemKind; workedFromFront?: true },
  strip: RoomLayoutStrip,
): boolean {
  if (standing !== "person" && standing !== "learner") return false;
  if (owner.kind === "support" && strip.role === "side") return true;
  return owner.workedFromFront === true && strip.role === "front";
}

/** CH5: two chairs paired by a case-stated besideActorId (either direction). */
function chairsArePaired(
  a: { kind: string; actorId?: string },
  b: { kind: string; actorId?: string },
  besideOf: ReadonlyMap<string, string>,
): boolean {
  if (a.kind !== "chair" || b.kind !== "chair" || a.actorId === undefined || b.actorId === undefined) return false;
  return besideOf.get(a.actorId) === b.actorId || besideOf.get(b.actorId) === a.actorId;
}

/** Grid route from just inside the door to the learner, needing a learner-path-wide corridor. */
function learnerPathExists(plan: RoomLayoutPlan): boolean {
  const learner = plan.items.find((item) => item.kind === "learner");
  if (learner === undefined) return true;
  const { widthM, depthM } = plan.room;
  const door = plan.room.door;
  const cell = 0.15;
  const cols = Math.max(1, Math.floor(widthM / cell));
  const rows = Math.max(1, Math.floor(depthM / cell));
  const expand = M.learnerPathM / 2;
  // The learner's own footprint is the destination, not an obstacle.
  const rects = plan.items
    .filter((item) => item.kind !== "learner")
    .map((item) => footprintRect(item.centre, item.localW, item.localD, item.rotationDeg));
  const blocked = (cx: number, cz: number): boolean =>
    rects.some((r) => cx > r.x - expand && cx < r.x + r.w + expand && cz > r.z - expand && cz < r.z + r.d + expand);
  const startX = door.hingeX + door.widthM / 2;
  const start: [number, number] = [Math.min(cols - 1, Math.max(0, Math.floor(startX / cell))), rows - 1];
  const target: [number, number] = [
    Math.min(cols - 1, Math.max(0, Math.floor(learner.centre.x / cell))),
    Math.min(rows - 1, Math.max(0, Math.floor(learner.centre.z / cell))),
  ];
  const key = (c: number, r: number): string => `${c},${r}`;
  const seen = new Set<string>([key(start[0], start[1])]);
  const queue: Array<[number, number]> = [start];
  while (queue.length > 0) {
    const [c, r] = queue.shift() as [number, number];
    if (c === target[0] && r === target[1]) return true;
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const nc = c + dc;
      const nr = r + dr;
      if (nc < 0 || nr < 0 || nc >= cols || nr >= rows || seen.has(key(nc, nr))) continue;
      const isTarget = nc === target[0] && nr === target[1];
      if (!isTarget && blocked(nc * cell + cell / 2, nr * cell + cell / 2)) continue;
      seen.add(key(nc, nr));
      queue.push([nc, nr]);
    }
  }
  return false;
}

/**
 * The plain-language problems with a plan as drawn. Pure: the planner runs
 * it on the plan it just made, and the recipe page runs it again the moment
 * faculty move an item, before the saved pick round-trip confirms it.
 */
export function checkRoomLayoutPlan(plan: RoomLayoutPlan): string[] {
  const problems: string[] = [];
  const { widthM, depthM } = plan.room;
  const items = plan.items;
  const rectOf = (item: RoomLayoutPlacedItem): RoomLayoutRect => footprintRect(item.centre, item.localW, item.localD, item.rotationDeg);

  items.forEach((item) => {
    const r = rectOf(item);
    if (!rectInsideRoom(r, widthM, depthM)) {
      problems.push(`${item.name} sticks out of the room — move it fully inside the walls.`);
    }
    for (const strip of item.workingSpaces) {
      if (!rectInsideRoom(strip.rect, widthM, depthM)) {
        const side = sideWord(strip.rect, item.centre);
        const wall = wallWord(strip.rect, widthM, depthM);
        problems.push(
          strip.role === "side" || strip.role === "side-clear"
            ? `${strip.label} on the ${side} side reaches past the ${wall} wall — move ${item.name} away from that wall.`
            : `${strip.label} reaches past the ${wall} wall — move ${item.name} away from that wall.`,
        );
      }
    }
  });

  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i] as RoomLayoutPlacedItem;
      const b = items[j] as RoomLayoutPlacedItem;
      if (rectsOverlap(rectOf(a), rectOf(b))) {
        problems.push(`${a.name} and ${b.name} overlap — move one of them.`);
        continue;
      }
      if ((a.kind === "person" || a.kind === "learner") && (b.kind === "person" || b.kind === "learner")) {
        const dist = Math.hypot(a.centre.x - b.centre.x, a.centre.z - b.centre.z);
        if (dist < M.standingSpacingM - 0.001) {
          problems.push(`${a.name} and ${b.name} stand too close together — leave at least 0.45 m between their centres.`);
        }
      }
    }
  }

  for (const item of items) {
    const r = rectOf(item);
    if (rectsOverlap(r, plan.room.door.swingRect)) {
      problems.push(`The door cannot open: ${item.name} is where the door swings.`);
    } else if (rectsOverlap(r, plan.room.door.manoeuvreRect)) {
      problems.push(`${item.name} blocks the clear space just inside the door.`);
    }
    for (const other of items) {
      if (other === item) continue;
      const pairedChairs =
        item.kind === "chair" &&
        other.kind === "chair" &&
        ((item.besideActorId !== undefined && item.besideActorId === other.actorId) ||
          (other.besideActorId !== undefined && other.besideActorId === item.actorId));
      for (const strip of other.workingSpaces) {
        if (isStaffStandingSpace(item.kind, other, strip)) continue;
        // CH5: paired chairs sit side by side on purpose, so each chair's
        // side-clear strip may reach the other's footprint.
        if (pairedChairs && strip.role === "side-clear") continue;
        if (rectsOverlap(r, strip.rect)) {
          problems.push(`${item.name} stands in ${strip.label.toLowerCase()} for ${other.name}.`);
        }
      }
    }
  }

  if (!learnerPathExists(plan)) {
    problems.push("The learner cannot reach the bedside from the door without squeezing past furniture — keep a clear path at least 0.92 m wide.");
  }
  return problems;
}

type WantedItem = {
  itemId: string;
  name: string;
  kind: RoomLayoutItemKind;
  supportKind?: string;
  actorId?: string;
  equipmentId?: string;
  workedFromFront?: true;
  /** CH5: chair pairing stated on the case (this actor sits beside that actor). */
  besideActorId?: string;
  localW: number;
  localD: number;
  sizeSource: string;
  /** Preferred rotation and centre (plan metres from the NW corner). */
  rotationDeg: number;
  anchor: { x: number; z: number };
  priority: number;
};

function seededHash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

export function planRoomLayout(input: RoomLayoutCaseInput): RoomLayoutPlan {
  const roomType = roomTypeForEnvironment(input.environmentId);
  const areaRow = roomAreaRowFor(roomType);
  const maxIndex = Math.min(
    STANDARD_ROOM_SIZES.length - 1,
    ROOM_TYPE_MAX_STANDARD_INDEX[roomType] ?? STANDARD_ROOM_SIZES.length - 1,
  );
  const maxSize = STANDARD_ROOM_SIZES[maxIndex] as { widthM: number; depthM: number };

  const contents: RoomLayoutContentsEntry[] = [];
  const wanted: WantedItem[] = [];
  const standingSize: RoomLayoutSize = {
    widthM: M.standingFootprintM,
    depthM: M.standingFootprintM,
    source: "Our assumption — standing footprint 0.44 × 0.44 m (see table)",
  };

  const supportWanted = (actor: RoomLayoutCaseInput["actors"][number], supportKind: string, sourceNote: string, sourceSizeKey: string): boolean => {
    const size = input.sizes[sourceSizeKey];
    const name = `${SUPPORT_WORDS[supportKind] ?? supportKind} — ${actorName(actor)}`;
    const itemId = `support-${actor.actorId}`;
    if (size === undefined) {
      contents.push({
        itemId,
        name,
        kind: "support",
        status: "missing",
        note: `The case names a ${supportKind.replace("_", " ")} for ${actorName(actor)}, but no measured size for it was supplied — it is not placed.`,
        actorId: actor.actorId,
      });
      return false;
    }
    const rotationDeg = size.depthM > size.widthM ? 90 : 0;
    const ext = footprintExtents(size.widthM, size.depthM, rotationDeg);
    wanted.push({
      itemId,
      name,
      kind: "support",
      supportKind,
      actorId: actor.actorId,
      localW: size.widthM,
      localD: size.depthM,
      sizeSource: size.source,
      rotationDeg,
      anchor: {
        x: M.headAccessM + ext.w / 2,
        z: M.bedSideAccessM + ext.d / 2,
      },
      priority: actor.role === "patient" ? 0 : 1,
    });
    contents.push({ itemId, name, kind: "support", status: "placed", note: sourceNote, actorId: actor.actorId });
    return true;
  };

  for (const actor of input.actors) {
    const display = actorName(actor);
    const placement = actor.placement?.supportSurface;
    const suggestion = placement === undefined && actor.role === "patient" ? input.supportSuggestion : undefined;
    const suggestionNote =
      input.supportSuggestionSource === "ai"
        ? "Not named in your case — suggested by the AI draft for your review."
        : "Not named in your case — suggested in the recipe list for your review.";
    if (placement === "bed" || placement === "stretcher" || placement === "exam_table") {
      supportWanted(actor, placement, `Named in your case: ${display} rests on a ${placement.replace("_", " ")}.`, placement);
    } else if (placement === "chair" || suggestion === "chair") {
      const size = input.sizes["chair"];
      const itemId = `chair-${actor.actorId}`;
      const name = `Chair — ${display}`;
      if (size === undefined) {
        contents.push({
          itemId,
          name,
          kind: "chair",
          status: "missing",
          note: `${display} is planned on a chair, but no measured chair size was supplied — it is not placed.`,
          actorId: actor.actorId,
        });
      } else {
        const besideName =
          placement === "chair" && actor.placement?.besideActorId !== undefined
            ? (input.actors.find((candidate) => candidate.actorId === actor.placement?.besideActorId)?.displayName ??
              actor.placement.besideActorId)
            : undefined;
        wanted.push({
          itemId,
          name,
          kind: "chair",
          actorId: actor.actorId,
          ...(placement === "chair" && actor.placement?.besideActorId !== undefined
            ? { besideActorId: actor.placement.besideActorId }
            : {}),
          localW: size.widthM,
          localD: size.depthM,
          sizeSource: size.source,
          rotationDeg: 180,
          anchor: { x: 1.2, z: 1.2 },
          priority: 2,
        });
        contents.push({
          itemId,
          name,
          kind: "chair",
          status: "placed",
          note:
            suggestion === "chair"
              ? suggestionNote
              : besideName !== undefined
                ? `Named in your case: ${display} sits on a chair beside ${besideName}.`
                : `Named in your case: ${display} sits on a chair.`,
          actorId: actor.actorId,
        });
      }
    } else if (placement === "none") {
      const measured = input.sizes[`person-${actor.actorId}`];
      const size = measured ?? standingSize;
      const itemId = `person-${actor.actorId}`;
      wanted.push({
        itemId,
        name: display,
        kind: "person",
        actorId: actor.actorId,
        localW: size.widthM,
        localD: size.depthM,
        sizeSource: size.source,
        rotationDeg: 180,
        anchor: { x: 1.6, z: 2.2 },
        priority: 4,
      });
      contents.push({ itemId, name: display, kind: "person", status: "placed", note: `Named in your case: ${display} stands.`, actorId: actor.actorId });
    } else if (suggestion !== undefined && suggestion !== "none") {
      supportWanted(actor, suggestion, suggestionNote, suggestion);
    } else if (suggestion === "none") {
      const itemId = `person-${actor.actorId}`;
      wanted.push({
        itemId,
        name: display,
        kind: "person",
        actorId: actor.actorId,
        localW: standingSize.widthM,
        localD: standingSize.depthM,
        sizeSource: standingSize.source,
        rotationDeg: 180,
        anchor: { x: 1.2, z: 1.2 },
        priority: 4,
      });
      contents.push({
        itemId,
        name: display,
        kind: "person",
        status: "placed",
        note: "Not named in your case — suggested standing in the recipe list for your review.",
        actorId: actor.actorId,
      });
    } else {
      contents.push({
        itemId: `missing-${actor.actorId}`,
        name: display,
        kind: actor.role === "patient" ? "support" : "person",
        status: "missing",
        note:
          actor.role === "patient"
            ? "Your case does not say what the patient lies or sits on — nothing is invented for it. Name a bed, trolley, exam table or chair in the case, or accept a suggestion in the list below."
            : `Your case does not say where ${display} sits or stands — nothing is invented for it.`,
        actorId: actor.actorId,
      });
    }
  }

  for (const raw of input.equipment) {
    const subjectId = raw.trim();
    if (subjectId === "") continue;
    if (subjectId === "wall-clock") {
      contents.push({
        itemId: "fixture-wall-clock",
        name: "Wall clock",
        kind: "wall-fixture",
        status: "wall-fixture",
        note: "Named in your case; planned as a wall fixture, not floor space.",
        equipmentId: subjectId,
      });
      continue;
    }
    const name = EQUIPMENT_NAMES[subjectId] ?? subjectId;
    const size = input.sizes[subjectId];
    if (size === undefined || EQUIPMENT_NAMES[subjectId] === undefined) {
      contents.push({
        itemId: `missing-equipment-${subjectId}`,
        name,
        kind: "equipment",
        status: "missing",
        note: `Your case names “${subjectId}”, but no measured size for it is known — it is not placed and nothing is invented for it.`,
        equipmentId: subjectId,
      });
      continue;
    }
    wanted.push({
      itemId: `equipment-${subjectId}`,
      name,
      kind: "equipment",
      equipmentId: subjectId,
      localW: size.widthM,
      localD: size.depthM,
      sizeSource: size.source,
      rotationDeg: 0,
      anchor: { x: 1, z: 1 },
      priority: 3,
    });
    contents.push({
      itemId: `equipment-${subjectId}`,
      name,
      kind: "equipment",
      status: "placed",
      note: `Named in your case: ${name.toLowerCase()}.`,
      equipmentId: subjectId,
    });
  }

  // CH5: besideActorId pairings stated on the case, either direction.
  const besideOf = new Map<string, string>(
    input.actors.flatMap((actor) =>
      actor.placement?.besideActorId !== undefined ? [[actor.actorId, actor.placement.besideActorId] as const] : [],
    ),
  );

  // Anchors that depend on the patient support, once it is known.
  const placedSupport = wanted.find((w) => w.kind === "support" && w.priority === 0) ?? wanted.find((w) => w.kind === "support");
  const supportCentre = placedSupport !== undefined ? placedSupport.anchor : undefined;
  const supportExt = placedSupport !== undefined ? footprintExtents(placedSupport.localW, placedSupport.localD, placedSupport.rotationDeg) : undefined;
  const patientChair = wanted.find((w) => w.kind === "chair" && w.actorId !== undefined && input.actors.find((a) => a.actorId === w.actorId)?.role === "patient");
  // CH5: with no bed the patient's own chair faces the learner (front = plan
  // south, rotation 0); a chair in a room with a bed keeps facing the bed (180).
  if (patientChair !== undefined && placedSupport === undefined) {
    patientChair.rotationDeg = 0;
    patientChair.workedFromFront = true;
  }
  // "The child sits beside the mother" and "the mother beside the child" are the
  // same pair: the patient's chair keeps its place and the other joins it.
  const patientBeside = wanted.find((w) => w !== patientChair && w.kind === "chair" && w.actorId !== undefined && w.actorId === patientChair?.besideActorId);
  if (patientChair?.actorId !== undefined && patientBeside !== undefined) {
    delete patientChair.besideActorId;
    patientBeside.besideActorId = patientChair.actorId;
  }
  const besideTargetOf = (w: WantedItem): WantedItem | undefined =>
    w.kind === "chair" && w.besideActorId !== undefined && w.besideActorId !== w.actorId
      ? wanted.find((candidate) => candidate.kind === "chair" && candidate.actorId === w.besideActorId)
      : undefined;
  // A chair is set beside another only once that one has its own place. Two
  // people each named beside the other: the first stands.
  const anchorOrder = wanted.filter((w) => besideTargetOf(w) === undefined);
  const followers = wanted.filter((w) => besideTargetOf(w) !== undefined);
  const standsAlone = new Set<WantedItem>();
  while (followers.length > 0) {
    let next = followers.findIndex((w) => anchorOrder.includes(besideTargetOf(w) as WantedItem));
    if (next < 0) {
      next = 0;
      standsAlone.add(followers[next] as WantedItem);
    }
    anchorOrder.push(...followers.splice(next, 1));
  }
  const seatedBeside = new Map<WantedItem, number>();
  if (placedSupport === undefined) {
    for (const chair of wanted.filter((w) => wanted.filter((other) => besideTargetOf(other) === w).length > 1)) {
      // Room for a chair on both sides, away from the west wall.
      chair.anchor = { x: chair.anchor.x + footprintExtents(chair.localW, chair.localD, chair.rotationDeg).w + 0.05, z: chair.anchor.z };
    }
  }
  for (const w of anchorOrder) {
    const besideTarget = standsAlone.has(w) ? undefined : besideTargetOf(w);
    if (w.kind === "chair" && besideTarget !== undefined) {
      // CH5: sit beside the named actor's chair — same row and facing, centres
      // half-width + half-width + a small gap apart (CHOICE: 0.05 m between
      // the chair footprints), which is within an adult's arm reach.
      const targetExt = footprintExtents(besideTarget.localW, besideTarget.localD, besideTarget.rotationDeg);
      const ext = footprintExtents(w.localW, w.localD, besideTarget.rotationDeg);
      w.rotationDeg = besideTarget.rotationDeg;
      if (besideTarget.workedFromFront === true) w.workedFromFront = true;
      // The second person beside the same chair takes its other side.
      const already = seatedBeside.get(besideTarget) ?? 0;
      seatedBeside.set(besideTarget, already + 1);
      const side = already % 2 === 0 ? 1 : -1;
      w.anchor = { x: besideTarget.anchor.x + side * (targetExt.w / 2 + 0.05 + ext.w / 2), z: besideTarget.anchor.z };
    } else if (w.kind === "chair" && supportCentre !== undefined && supportExt !== undefined) {
      const ext = footprintExtents(w.localW, w.localD, w.rotationDeg);
      w.anchor = {
        x: supportCentre.x + supportExt.w * 0.3,
        z: supportCentre.z + supportExt.d / 2 + M.bedSideAccessM + 0.2 + ext.d / 2,
      };
    } else if (w.kind === "equipment" && w.equipmentId === "bedside-monitor" && supportCentre !== undefined && supportExt !== undefined) {
      // Head-end monitors would stand in the bed's north working strip; the plan puts the monitor
      // past the foot end instead, facing back along the bed (front = local +z, rotated to −x).
      w.rotationDeg = 90;
      const ext = footprintExtents(w.localW, w.localD, w.rotationDeg);
      w.anchor = {
        x: supportCentre.x + supportExt.w / 2 + 0.05 + M.clearFloorFrontDepthM + ext.w / 2,
        z: supportCentre.z - supportExt.d / 2 + ext.d / 2,
      };
    } else if (w.kind === "equipment" && supportCentre !== undefined && supportExt !== undefined) {
      const ext = footprintExtents(w.localW, w.localD, w.rotationDeg);
      w.anchor = {
        x: supportCentre.x + supportExt.w / 2 + M.footClearM + 0.3 + ext.w / 2,
        z: supportCentre.z,
      };
    } else if (w.kind === "person" && supportCentre !== undefined && supportExt !== undefined) {
      w.anchor = {
        x: supportCentre.x - supportExt.w / 2 + 0.9,
        z: supportCentre.z + supportExt.d / 2 + M.bedSideAccessM / 2,
      };
    }
  }

  // The learner: always in the contents (the exam needs one), standing at the bedside when there is a bed.
  const learnerMeasured = input.sizes["learner"];
  const learnerSize = learnerMeasured ?? standingSize;
  wanted.push({
    itemId: "learner",
    name: "Learner",
    kind: "learner",
    localW: learnerSize.widthM,
    localD: learnerSize.depthM,
    sizeSource: learnerSize.source,
    rotationDeg: 180,
    anchor:
      supportCentre !== undefined && supportExt !== undefined
        ? { x: supportCentre.x + supportExt.w * 0.22, z: supportCentre.z + supportExt.d / 2 + M.bedSideAccessM / 2 }
        : patientChair !== undefined
          ? // CH5: with no bed support, the learner stands in front of the
            // patient's chair (the chair faces plan south), 0.55 m clear of
            // its front edge — within reach of the seated patient.
            {
              x: patientChair.anchor.x,
              z:
                patientChair.anchor.z +
                footprintExtents(patientChair.localW, patientChair.localD, patientChair.rotationDeg).d / 2 +
                0.55 +
                learnerSize.depthM / 2,
            }
          : { x: Math.min(2.2, maxSize.widthM - 0.6), z: Math.min(2.2, maxSize.depthM - 0.6) },
    priority: 5,
  });
  contents.push({
    itemId: "learner",
    name: "Learner",
    kind: "learner",
    status: "placed",
    note:
      input.learningObjectives.length > 0
        ? "The learner stands at the bedside, where the case's learner actions happen."
        : "Your case does not name what the learner must do — the learner is still planned at the bedside.",
  });

  const ordered = [...wanted].sort((a, b) => a.priority - b.priority || a.itemId.localeCompare(b.itemId));
  const placed: RoomLayoutPlacedItem[] = [];
  const unplaced: WantedItem[] = [];

  const candidateOffsets = (): Array<{ dx: number; dz: number }> => {
    const offsets: Array<{ dx: number; dz: number }> = [];
    for (let dz = -2.4; dz <= 2.401; dz += 0.3) {
      for (let dx = -2.4; dx <= 2.401; dx += 0.3) offsets.push({ dx: round3(dx), dz: round3(dz) });
    }
    return offsets.sort((a, b) => a.dx * a.dx + a.dz * a.dz - (b.dx * b.dx + b.dz * b.dz));
  };
  const offsets = candidateOffsets();

  for (const w of ordered) {
    const move = input.moves[w.itemId];
    let chosen: { x: number; z: number; rotationDeg: number } | undefined;
    if (move !== undefined && Number.isFinite(move.x) && Number.isFinite(move.z) && Number.isFinite(move.rotationDeg)) {
      chosen = { x: move.x, z: move.z, rotationDeg: move.rotationDeg };
    } else {
      let bestScore = Number.POSITIVE_INFINITY;
      for (const off of offsets) {
        const centre = { x: round3(w.anchor.x + off.dx), z: round3(w.anchor.z + off.dz) };
        const rect = footprintRect(centre, w.localW, w.localD, w.rotationDeg);
        if (!rectInsideRoom(rect, maxSize.widthM, maxSize.depthM)) continue;
        const strips = deriveWorkingSpaces({
          kind: w.kind,
          ...(w.supportKind !== undefined ? { supportKind: w.supportKind } : {}),
          centre,
          localW: w.localW,
          localD: w.localD,
          rotationDeg: w.rotationDeg,
        });
        if (strips.some((s) => !rectInsideRoom(s.rect, maxSize.widthM, maxSize.depthM))) continue;
        const clash = placed.some((p) => {
          const pr = footprintRect(p.centre, p.localW, p.localD, p.rotationDeg);
          if ((w.kind === "person" || w.kind === "learner") && (p.kind === "person" || p.kind === "learner")) {
            if (Math.hypot(centre.x - p.centre.x, centre.z - p.centre.z) < M.standingSpacingM) return true;
          }
          // Same tolerance as checkRoomLayoutPlan, so an automatic place never fails the check.
          // CH5: paired chairs may reach each other's side-clear strips.
          const paired = chairsArePaired(w, p, besideOf);
          return (
            rectsOverlap(rect, pr) ||
            p.workingSpaces.some((s) => !isStaffStandingSpace(w.kind, p, s) && !(paired && s.role === "side-clear") && rectsOverlap(rect, s.rect)) ||
            strips.some((s) => !isStaffStandingSpace(p.kind, w, s) && !(paired && s.role === "side-clear") && rectsOverlap(pr, s.rect))
          );
        });
        if (clash) continue;
        const dist = Math.hypot(off.dx, off.dz);
        const tie = seededHash(`${input.seed}:${w.itemId}:${centre.x},${centre.z}`);
        const score = dist * 10 + tie * 0.001;
        if (score < bestScore) {
          bestScore = score;
          chosen = { x: centre.x, z: centre.z, rotationDeg: w.rotationDeg };
          if (dist === 0) break;
        }
      }
    }
    if (chosen === undefined) {
      unplaced.push(w);
      continue;
    }
    const ext = footprintExtents(w.localW, w.localD, chosen.rotationDeg);
    placed.push({
      itemId: w.itemId,
      name: w.name,
      kind: w.kind,
      ...(w.supportKind !== undefined ? { supportKind: w.supportKind } : {}),
      ...(w.actorId !== undefined ? { actorId: w.actorId } : {}),
      ...(w.workedFromFront === true ? { workedFromFront: true as const } : {}),
      ...(w.kind === "chair" &&
      w.besideActorId !== undefined &&
      wanted.some((candidate) => candidate.kind === "chair" && candidate.actorId === w.besideActorId)
        ? { besideActorId: w.besideActorId }
        : {}),
      ...(w.equipmentId !== undefined ? { equipmentId: w.equipmentId } : {}),
      centre: { x: round3(chosen.x), z: round3(chosen.z) },
      rotationDeg: chosen.rotationDeg,
      footprint: { w: round3(ext.w), d: round3(ext.d) },
      localW: w.localW,
      localD: w.localD,
      sizeSource: w.sizeSource,
      moved: move !== undefined,
      workingSpaces: deriveWorkingSpaces({
        kind: w.kind,
        ...(w.supportKind !== undefined ? { supportKind: w.supportKind } : {}),
        centre: chosen,
        localW: w.localW,
        localD: w.localD,
        rotationDeg: chosen.rotationDeg,
      }),
    });
  }

  for (const w of unplaced) {
    const entry = contents.find((c) => c.itemId === w.itemId);
    if (entry !== undefined) {
      entry.status = "no-space";
      entry.note = `No place fits ${w.name} with its working space clear, even in the largest ${areaRow.label}. It is not placed.`;
    }
  }

  // Size from extents (positions first, then the room).
  let neededW = 0;
  let neededD = 0;
  let bindingItem: RoomLayoutPlacedItem | undefined;
  for (const item of placed) {
    const r = footprintRect(item.centre, item.localW, item.localD, item.rotationDeg);
    const east = Math.max(r.x + r.w, ...item.workingSpaces.map((s) => s.rect.x + s.rect.w));
    const south = Math.max(r.z + r.d, ...item.workingSpaces.map((s) => s.rect.z + s.rect.d));
    if (east > neededW) {
      neededW = east;
      bindingItem = item;
    }
    neededD = Math.max(neededD, south);
  }
  let standardIndex = STANDARD_ROOM_SIZES.findIndex(
    (s, idx) => idx <= maxIndex && s.widthM >= neededW - 1e-9 && s.depthM >= neededD - 1e-9 && s.widthM * s.depthM >= areaRow.minAreaM2 - 1e-9,
  );
  let refusal: string | undefined;
  if (standardIndex < 0) {
    standardIndex = maxIndex;
    const sizeName = `${maxSize.widthM.toFixed(1)} × ${maxSize.depthM.toFixed(1)} m`;
    if (unplaced.length > 0) {
      refusal = unplaced
        .map((w) => `The ${w.name} does not fit: even in the largest ${areaRow.label} (${sizeName}) there is no place for it with its working space clear`)
        .join("; ");
    } else if (neededW > maxSize.widthM + 1e-9) {
      refusal = `This ${areaRow.label} cannot fit everything: ${bindingItem?.name ?? "the plan"} needs ${neededW.toFixed(2)} m across, and the largest ${areaRow.label} is ${sizeName}. Remove something, or choose a bigger room type.`;
    } else {
      refusal = `This ${areaRow.label} cannot fit everything: the plan needs ${neededD.toFixed(2)} m deep, and the largest ${areaRow.label} is ${sizeName}. Remove something, or choose a bigger room type.`;
    }
  } else if (unplaced.length > 0) {
    refusal = unplaced
      .map((w) => `The ${w.name} does not fit: even in the largest ${areaRow.label} (${maxSize.widthM.toFixed(1)} × ${maxSize.depthM.toFixed(1)} m) there is no place for it with its working space clear`)
      .join("; ");
    standardIndex = maxIndex;
  }
  const chosenSize = STANDARD_ROOM_SIZES[standardIndex] as { widthM: number; depthM: number };

  // Door on the south wall, searched east to west: first a place with the swing and the space inside
  // the door clear, else one with a clear swing.
  const doorSwingRect = (x: number): RoomLayoutRect => ({ x, z: round3(chosenSize.depthM - M.doorWidthM), w: M.doorWidthM, d: M.doorWidthM });
  const doorManoeuvreRect = (x: number): RoomLayoutRect => ({
    x,
    z: round3(Math.max(0, chosenSize.depthM - M.turningDiameterM)),
    w: round3(M.doorWidthM + M.doorLatchBeyondM),
    d: round3(Math.min(M.turningDiameterM, chosenSize.depthM)),
  });
  const isClear = (rect: RoomLayoutRect): boolean =>
    placed.every((p) => !rectsOverlap(footprintRect(p.centre, p.localW, p.localD, p.rotationDeg), rect));
  const doorCandidates: number[] = [];
  for (let x = chosenSize.widthM - M.doorWidthM; x >= 0.3 - 1e-9; x -= 0.3) doorCandidates.push(round3(x));
  // LAY2: only door positions the generator's pinned cutter can actually cut
  // (centre clear of both outer corners — coordinates.ts) may be planned;
  // the eastmost candidate flush with the corner would be refused inside
  // generation, so a planned door must never sit there.
  const buildableDoorCandidates = doorCandidates.filter(
    (x) => plannedDoorRefusal({ hingeX: x, widthM: M.doorWidthM }, chosenSize.widthM) === null,
  );
  const hingeX =
    buildableDoorCandidates.find((x) => isClear(doorSwingRect(x)) && isClear(doorManoeuvreRect(x))) ??
    buildableDoorCandidates.find((x) => isClear(doorSwingRect(x))) ??
    // Every place is blocked: plan one that can be built; the checks name what blocks the door.
    buildableDoorCandidates[0] ??
    round3((chosenSize.widthM - M.doorWidthM) / 2);
  const door = {
    wall: "south" as const,
    widthM: M.doorWidthM,
    hingeX,
    swingRect: doorSwingRect(hingeX),
    manoeuvreRect: doorManoeuvreRect(hingeX),
  };

  const wallFixtures: RoomLayoutPlan["room"]["wallFixtures"] = [];
  const supportItem = placed.find((p) => p.kind === "support");
  if (supportItem !== undefined) {
    const r = footprintRect(supportItem.centre, supportItem.localW, supportItem.localD, supportItem.rotationDeg);
    // The head end is the bed's west end (deriveWorkingSpaces), so the panel is on the west wall, centred on the bed.
    const fromM = round3(Math.max(0, r.z - 0.3));
    wallFixtures.push({ name: "Medical services panel", wall: "west", fromM, lengthM: round3(r.z + r.d + 0.3 - fromM) });
  }
  if (input.equipment.some((e) => e.trim() === "wall-clock")) {
    wallFixtures.push({ name: "Wall clock", wall: "north", fromM: round3(Math.max(0, chosenSize.widthM - 0.7)), lengthM: 0.4 });
  }

  const ceilingHeightM = input.builtRoom?.ceilingHeightM ?? 2.65;
  let differsText = "";
  // LAY2: the plan now drives the build, so a sentence is claimed only when
  // an already-built room really differs from this plan (the plan changed
  // after that build). Nothing built yet (built: false) claims nothing.
  if (input.builtRoom !== undefined && input.builtRoom.built !== false) {
    const bw = input.builtRoom.widthM;
    const bd = input.builtRoom.depthM;
    if (Math.abs(bw - chosenSize.widthM) > 0.05 || Math.abs(bd - chosenSize.depthM) > 0.05) {
      differsText = `The room that is built is ${bw.toFixed(1)} × ${bd.toFixed(1)} m; this plan is ${chosenSize.widthM.toFixed(1)} × ${chosenSize.depthM.toFixed(1)} m. Build the room again to rebuild it to this plan.`;
    } else if (
      input.builtRoom.doorHingeX !== undefined
      && (Math.abs(input.builtRoom.doorHingeX - hingeX) > 0.05 || Math.abs(input.builtRoom.doorWidthM - M.doorWidthM) > 0.05)
    ) {
      differsText = "The door of the room that is built is not where this plan puts it. Build the room again to rebuild it to this plan.";
    }
  }

  const plan: RoomLayoutPlan = {
    schema: "openclinxr.room-layout.v1",
    scenarioId: input.scenarioId,
    seed: input.seed,
    environmentId: input.environmentId,
    roomType,
    roomTypeLabel: areaRow.label,
    status: refusal !== undefined ? "refused" : "planned",
    ...(refusal !== undefined ? { refusal } : {}),
    room: {
      widthM: chosenSize.widthM,
      depthM: chosenSize.depthM,
      ceilingHeightM,
      standardIndex,
      minAreaM2: areaRow.minAreaM2,
      door,
      wallFixtures,
    },
    differsText,
    items: placed,
    contents,
    learnerActions: [...input.learningObjectives],
    problems: [],
    workingSpaceTable: WORKING_SPACE_TABLE,
    roomAreaTable: ROOM_AREA_TABLE,
  };
  plan.problems = refusal !== undefined ? [refusal, ...checkRoomLayoutPlan(plan)] : checkRoomLayoutPlan(plan);
  return plan;
}
