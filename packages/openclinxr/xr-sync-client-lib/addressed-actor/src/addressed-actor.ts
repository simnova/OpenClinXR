/** C28: which cast actor the learner's typed text addresses. Pure, so the shell and the tests share one rule. */

export interface AddressedActorInput {
  actorIds: readonly string[];
  /** The actor in the learner's view cone, if any. */
  gazedActorId?: string | undefined;
  /** The actor whose server turn played last. */
  lastSpokeActorId?: string | undefined;
  /** The actor the learner's last send addressed. */
  lastAddressedActorId?: string | undefined;
}

/** Gaze, then last speaker, then last addressed, then the first cast actor; ids outside the cast are ignored. */
export function pickAddressedActor(input: AddressedActorInput): string | undefined {
  for (const candidate of [input.gazedActorId, input.lastSpokeActorId, input.lastAddressedActorId]) {
    if (candidate !== undefined && input.actorIds.includes(candidate)) return candidate;
  }
  return input.actorIds[0];
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** What the shell reports about the learner's view: eye, view axis and each cast actor's head position. */
export interface GazeView {
  eye: Vec3;
  forward: Vec3;
  actors: ReadonlyArray<Vec3 & { actorId: string }>;
}

/** The part of a scene object read here: its world matrix, column-major as three.js keeps it. */
export interface PlacedObject {
  matrixWorld: { elements: ArrayLike<number> };
  updateWorldMatrix(updateParents: boolean, updateChildren: boolean): void;
  getObjectByName?(name: string): PlacedObject | undefined;
}

/** Eye height above the floor used only until a person's head has loaded. */
const STANDING_HEAD_Y_M = 1.18;

/** The learner's view: the scene camera, and where each person's head really is (lying, seated or standing). */
export function gazeViewOf(camera: PlacedObject | undefined, slots: Iterable<readonly [string, PlacedObject]>): GazeView | undefined {
  if (camera === undefined) return undefined;
  const at = (object: PlacedObject): ArrayLike<number> => {
    object.updateWorldMatrix(true, false);
    return object.matrixWorld.elements;
  };
  const cam = at(camera);
  return {
    eye: { x: cam[12] ?? 0, y: cam[13] ?? 0, z: cam[14] ?? 0 },
    // A camera looks along its own -Z.
    forward: { x: -(cam[8] ?? 0), y: -(cam[9] ?? 0), z: -(cam[10] ?? 0) },
    actors: [...slots].map(([actorId, slot]) => {
      const head = slot.getObjectByName?.("head");
      const m = at(head ?? slot);
      return { actorId, x: m[12] ?? 0, y: (m[13] ?? 0) + (head ? 0 : STANDING_HEAD_Y_M), z: m[14] ?? 0 };
    }),
  };
}

/** The actor nearest the view axis within maxAngleDeg of it; undefined when none is, or the view axis has no length. */
export function gazedActorId(
  eye: Vec3,
  forward: Vec3,
  actors: ReadonlyArray<Vec3 & { actorId: string }>,
  maxAngleDeg = 30,
): string | undefined {
  const forwardLength = Math.hypot(forward.x, forward.y, forward.z);
  if (forwardLength === 0) return undefined;
  const minCos = Math.cos((maxAngleDeg * Math.PI) / 180);
  let best: { actorId: string; cos: number } | undefined;
  for (const actor of actors) {
    const dx = actor.x - eye.x;
    const dy = actor.y - eye.y;
    const dz = actor.z - eye.z;
    const length = Math.hypot(dx, dy, dz);
    if (length === 0) continue;
    const cos = (dx * forward.x + dy * forward.y + dz * forward.z) / (length * forwardLength);
    if (cos >= minCos && (best === undefined || cos > best.cos)) best = { actorId: actor.actorId, cos };
  }
  return best?.actorId;
}

/** Spoken words a learner uses to address an actor of this role ("Nurse, ...", "Mom, ..."). */
export function addressTermsForRole(role: string): string[] {
  switch (role) {
    case "nurse":
    case "nurse_observer":
      return ["nurse"];
    case "parent":
      return ["mom", "mum", "mother", "dad", "father"];
    case "physician":
      return ["doctor", "doc", "physician"];
    case "consultant":
      return ["doctor", "consultant"];
    case "respiratory_therapist":
      return ["respiratory therapist", "therapist"];
    case "family_member":
      return ["family member"];
    case "other":
      return [];
    default:
      return [role.replaceAll("_", " ")];
  }
}

const ADDRESS_LEAD = String.raw`^\s*(?:(?:hey|ok|okay|so|now|excuse me)\s+)?`;
const escapeTerm = (term: string): string => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, String.raw`\s+`);

/**
 * The actor a role word addresses: leading ("Nurse, ...", "hey nurse what ...") or trailing
 * ("... vitals nurse?", as speech recognition drops the comma). A mid-sentence mention is discussion
 * and addresses nobody; a term two actors share addresses nobody. Ported from OpenCloudXR's
 * clinical-exam-demo explicitAddressee.
 */
export function vocativeActorId(text: string, cast: ReadonlyArray<{ actorId: string; terms: readonly string[] }>): string | undefined {
  const matched = new Set<string>();
  for (const actor of cast) {
    for (const term of actor.terms) {
      const t = escapeTerm(term);
      if (new RegExp(`${ADDRESS_LEAD}${t}\\b`, "i").test(text) || new RegExp(String.raw`\b${t}\s*[.?!]*\s*$`, "i").test(text)) {
        matched.add(actor.actorId);
      }
    }
  }
  return matched.size === 1 ? [...matched][0] : undefined;
}
