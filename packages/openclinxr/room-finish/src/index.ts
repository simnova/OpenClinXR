/**
 * Public interface of @openclinxr/room-finish.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/room-building`
 * (SP4B): the room_clinic_finish station (deterministic finish recipe,
 * compose.py stage, finish-feature validation) and the lighting_design
 * station (deterministic lighting rig). Consumers outside this package:
 * room-building-lib/stage-cache (planRoomClinicFinish / planLightingDesign for
 * stage-key file lists), room-building (runRoomClinicFinish,
 * runLightingDesign, validateRoomFinishFeatures in the room chain and
 * recipe registry) and factory-stations (lightingDesignRunner in the
 * station registry).
 */
export { type RoomFinishFeatures, validateRoomFinishFeatures } from "./room_clinic_finish/finish-features.js";
export { planRoomClinicFinish, runRoomClinicFinish } from "./room_clinic_finish/run.js";
export { lightingDesignRunner, planLightingDesign, runLightingDesign } from "./lighting_design/run.js";
