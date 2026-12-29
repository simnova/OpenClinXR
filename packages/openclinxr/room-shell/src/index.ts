/**
 * Public interface of @openclinxr/room-shell.
 *
 * Named lists, not `export *`. Extracted from `@openclinxr/room-building`
 * (SP4B): the room_generate station (Infinigen generate, albedo/occlusion
 * bakes, trim-locked simplify) is the lowest room layer. Consumers outside
 * this package: room-finish (canonicalizeRoomDoors after its Blender
 * export), room-building-lib/stage-cache (planRoomGenerate for stage-key file lists,
 * ROOM_GENERATE_MODULE_REL / ROOM_GENERATE_EXTRACT_REL), room-building
 * (runRoomGenerate in the room chain), factory-stations (roomGenerateRunner
 * in the station registry) and the tools room-bake CLIs (planRoomGenerate,
 * runRoomGenerate, ROOM_ALBEDO_REL, ROOM_OCCLUSION_REL).
 */
export {
  ROOM_GENERATE_EXTRACT_REL,
  ROOM_GENERATE_MODULE_REL,
} from "./room_generate/generate.js";
export {
  planRoomGenerate,
  ROOM_ALBEDO_REL,
  ROOM_OCCLUSION_REL,
  roomGenerateRunner,
  runRoomGenerate,
} from "./room_generate/run.js";
export { canonicalizeRoomDoors } from "./room_generate/simplify.js";
