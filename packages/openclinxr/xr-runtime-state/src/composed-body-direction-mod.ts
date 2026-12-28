/**
 * The two staged people face the way they were placed.
 *
 * They used to swivel as a whole, up to 7 degrees either way, chair or not, which read as floating;
 * looking about is in the idle joint movement now (xr-humanoid-animation idle-life-mod.ts).
 *
 * A supine person is skipped: the plant hold owns their orientation, and writing a yaw here lifts
 * the head off the pillow. A person walking or settling under a locomotion order is skipped too:
 * writing their placed heading every frame undoes the turn they are making.
 */
export function applyStationIdleSway(input: {
  patient: { rotation: { y: number }; userData: Record<string, unknown>; children?: unknown[] };
  nurse: { rotation: { y: number }; userData: Record<string, unknown> };
}): void {
  const posture = (userData: Record<string, unknown> | undefined): unknown => userData?.["openClinXrActorPosture"];
  const heading = (userData: Record<string, unknown>): number => {
    const placed = userData["openClinXrBaseHeadingRadians"];
    return typeof placed === "number" ? placed : 0;
  };
  const supine =
    posture(input.patient.userData) === "supine"
    || (input.patient.children ?? []).some((child) => posture((child as { userData?: Record<string, unknown> }).userData) === "supine");
  if (!supine) input.patient.rotation.y = heading(input.patient.userData);
  if (input.nurse.userData["openClinXrLocomotionOrderActive"] !== true) input.nurse.rotation.y = heading(input.nurse.userData);
}
