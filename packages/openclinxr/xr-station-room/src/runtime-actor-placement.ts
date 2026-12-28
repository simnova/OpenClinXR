import {
  resolveActorPosture,
  seatedVerticalOffsetForSeatHeight,
  supineVerticalOffsetSeed,
} from "@openclinxr/asset-registry/actor-posture";
import { resolveEnvironmentShellDescriptor } from "@openclinxr/asset-registry";
import { resolveFixtureSlotPosition } from "@openclinxr/asset-registry/environment-zone-templates";
import type {
  EncounterRuntimeActorPlacement,
  LearnerRuntimeAssetBundle,
} from "@openclinxr/asset-registry/runtime-bundles";
import { supportedActorPlacementPosition } from "@openclinxr/xr-runtime-state";
import type { Group } from "three";

/** The shipped station's canonical patient fallback for capture-time staging resolution. */
export const defaultPatientActorPlacement = {
  slotKind: "primary_patient",
  position: { x: -0.72, y: 1.06, z: -0.12 },
  scale: { x: 1.1, y: 1.1, z: 1.1 },
  verticalOffsetMeters: -0.98,
  labelPrefix: "Patient",
} satisfies EncounterRuntimeActorPlacement;

function hasVector3(value: unknown): value is { x: number; y: number; z: number } {
  if (!value || typeof value !== "object") return false;
  const vector = value as { x?: unknown; y?: unknown; z?: unknown };
  return typeof vector.x === "number" && typeof vector.y === "number" && typeof vector.z === "number";
}

type RoomPatientSupport = {
  posture: "standing" | "seated" | "supine";
  position: { x: number; y: number; z: number };
  supportInstanceId: string | undefined;
};

/**
 * U7c: the surface this room itself mounts that can carry the patient — its
 * stretcher slot, else its exam-surface slot, else its patient chair — read
 * from the shared environment descriptor (the same slot table the shell
 * builder mounts), never from case or bundle data. Null posture is standing
 * on the fallback plant when the room mounts none of the three.
 */
function roomPatientSupportSurface(environmentId: string, fallback: EncounterRuntimeActorPlacement): RoomPatientSupport {
  const resolved = resolveEnvironmentShellDescriptor(environmentId);
  const room = {
    widthMeters: resolved.descriptor.roomWidthMeters,
    depthMeters: resolved.descriptor.roomDepthMeters,
    heightMeters: resolved.descriptor.roomHeightMeters,
  };
  const slot = (slotId: string) =>
    resolved.descriptor.fixtureSlots.find((candidate) => candidate.slotId === slotId);
  const stretcher = slot("stretcher");
  if (stretcher) {
    return {
      posture: "supine",
      position: resolveFixtureSlotPosition(stretcher, room, room),
      supportInstanceId: `${environmentId}:stretcher`,
    };
  }
  const examSurface = slot("exam_surface");
  if (examSurface) {
    return {
      posture: "supine",
      position: resolveFixtureSlotPosition(examSurface, room, room),
      supportInstanceId: `${environmentId}:exam_surface`,
    };
  }
  const patientChair = slot("patient_chair");
  if (patientChair) {
    return {
      posture: "seated",
      position: resolveFixtureSlotPosition(patientChair, room, room),
      supportInstanceId: `${environmentId}:patient_chair`,
    };
  }
  return { posture: "standing", position: fallback.position, supportInstanceId: undefined };
}

function namedSupportSlotMounted(environmentId: string, supportInstanceId: string | undefined): boolean {
  if (!supportInstanceId?.startsWith(`${environmentId}:`)) {
    return false;
  }
  const slotId = supportInstanceId.slice(environmentId.length + 1);
  return resolveEnvironmentShellDescriptor(environmentId).descriptor.fixtureSlots.some(
    (candidate) => candidate.slotId === slotId,
  );
}

/**
 * The app's actor-placement decision, extracted so the station runtime and
 * isolated product-rig bridge consume one contract.
 */
export function resolveRuntimeActorPlacement(input: {
  bundle: Pick<LearnerRuntimeAssetBundle, "sceneManifest">;
  actorId: string;
  fallback: EncounterRuntimeActorPlacement;
  mountedSupportInstanceIds?: readonly string[];
  scenarioId: string;
  environmentId: string;
  patientChairSeatHeightMeters: number;
  onRefusalReason?: (reason: string) => void;
  /**
   * U7c: true only when the app holds a resolved authored case and this slot
   * is its placeholder patient. The bundle placement behind that patient is
   * the ED manifest builder's fallback (supine on a stretcher this room may
   * not mount), so the room's own carrying surface decides posture, anchor
   * and named support instead — unless the case itself authored a placement
   * whose named support this room does mount, which stands untouched.
   * Absent/false keeps every built-in resolution byte-identical.
   */
  authoredPlaceholderPatient?: boolean | undefined;
}): EncounterRuntimeActorPlacement {
  const placement = input.bundle.sceneManifest.actorPlacements?.[input.actorId];
  const slotKind = placement?.slotKind ?? input.fallback.slotKind;
  const declaredPosture = resolveActorPosture({
    declared: placement?.posture ?? input.fallback.posture,
    scenarioId: input.scenarioId,
    environmentId: input.environmentId,
    slotKind,
  });
  const authoredIntent = placement?.placementProvenance === "authored_intent";
  const useRoomSupport = input.authoredPlaceholderPatient === true
    && slotKind === "primary_patient"
    && (!authoredIntent
      || (declaredPosture !== "standing"
        // A built case brings its own chair or bed (supportMount), whether or not
        // this kind of room normally has one.
        && placement?.supportMount === undefined
        && !namedSupportSlotMounted(input.environmentId, placement?.supportInstanceId)));
  const roomSupport = useRoomSupport
    ? roomPatientSupportSurface(input.environmentId, input.fallback)
    : undefined;
  const posture = roomSupport?.posture ?? declaredPosture;
  const verticalOffsetMeters = posture === "seated"
    ? seatedVerticalOffsetForSeatHeight(input.patientChairSeatHeightMeters)
    : posture === "supine"
      ? supineVerticalOffsetSeed()
      : roomSupport
        ? input.fallback.verticalOffsetMeters
        : (placement?.verticalOffsetMeters ?? input.fallback.verticalOffsetMeters);
  const position = roomSupport?.position
    ?? (hasVector3(placement?.position) ? placement.position : input.fallback.position);
  const supportInstanceId = roomSupport ? roomSupport.supportInstanceId : placement?.supportInstanceId;
  const supported = supportedActorPlacementPosition({
    posture,
    actorId: input.actorId,
    slotKind,
    mountedSupportInstanceIds: input.mountedSupportInstanceIds,
    scenarioId: input.scenarioId,
    environmentId: input.environmentId,
    resolvedPosition: position,
    ...(supportInstanceId ? { supportInstanceId } : {}),
    ...(placement?.plantOffsetMeters ? { authoredOffsetMeters: placement.plantOffsetMeters } : {}),
    ...(posture === "standing" && placement?.plantOffsetMeters
      ? { floorFrame: { frameId: `${input.environmentId}:floor`, originY: 0, originXz: { x: 0, z: 0 } } }
      : {}),
  });
  if (supported.refusalReason) input.onRefusalReason?.(supported.refusalReason);
  const result: EncounterRuntimeActorPlacement = {
    ...input.fallback,
    ...placement,
    position: supported.position,
    placementProvenance: roomSupport ? supported.provenance : (placement?.placementProvenance ?? supported.provenance),
    scale: hasVector3(placement?.scale) ? placement.scale : input.fallback.scale,
    supportAcceptance: supported.supportAcceptance,
    verticalOffsetMeters,
    labelPrefix: placement?.labelPrefix ?? input.fallback.labelPrefix,
    posture,
  };
  if (supportInstanceId !== undefined) {
    result.supportInstanceId = supportInstanceId;
  } else if (roomSupport) {
    // Standing: the bundle's named support does not apply. Built-in cases
    // keep the fallback's support through the spread above.
    delete result.supportInstanceId;
  }
  // The exam table's long axis is Z while a supine body's axis is X: turn the
  // placeholder body along the table (head −X local → −Z world, the pillow
  // end) unless the case authored its own heading.
  if (roomSupport?.supportInstanceId?.endsWith(":exam_surface") && placement?.headingRadians === undefined) {
    result.headingRadians = -Math.PI / 2;
  }
  return result;
}

/** Stamp whether authored framing owns the resolved patient position. */
export function stampAuthoredFramingIntent(
  actor: Group,
  placement: EncounterRuntimeActorPlacement,
): void {
  actor.userData["openClinXrPreserveResolvedPlacement"] =
    placement.placementProvenance === "authored_intent";
}

/** Consume authored yaw after framing and record the stable frame-loop base. */
export function consumeAuthoredHeading(
  actor: Group,
  placement: EncounterRuntimeActorPlacement,
  actorId: string,
): void {
  if (actorId && typeof placement.headingRadians === "number") {
    actor.rotation.y = placement.headingRadians;
    actor.userData["openClinXrConsumedHeadingRadians"] = placement.headingRadians;
  }
  actor.userData["openClinXrBaseHeadingRadians"] = actor.rotation.y;
}

/** Apply the patient-root transform in the same order used by the shipped station. */
export function applyStagedPatientRootTransform(input: {
  patient: Group;
  placement: EncounterRuntimeActorPlacement;
  patientActorId: string;
  applyActorFraming: (
    actor: Group,
    actorId: string,
    placement: EncounterRuntimeActorPlacement,
  ) => void;
}): void {
  const { patient, placement, patientActorId } = input;
  patient.position.set(placement.position.x, placement.position.y, placement.position.z);
  patient.scale.set(placement.scale.x, placement.scale.y, placement.scale.z);
  patient.userData["openClinXrActorPosture"] = placement.posture ?? "standing";
  stampAuthoredFramingIntent(patient, placement);
  if (patientActorId) input.applyActorFraming(patient, patientActorId, placement);
  // Preserve the shipped ordering: framing sees role/posture but not the slot-kind stamp.
  patient.userData["openClinXrSlotKind"] = "primary_patient";
  consumeAuthoredHeading(patient, placement, patientActorId);
  patient.updateMatrixWorld(true);
}
