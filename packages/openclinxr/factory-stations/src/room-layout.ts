/** LAY1 room-layout planner (pure, browser-safe); isolated from the station root like ./room-chain. */
export type { RoomLayoutCaseInput, RoomLayoutPlan, RoomLayoutPlacedItem } from "./room_layout/plan.js";
export { checkRoomLayoutPlan, deriveWorkingSpaces, planRoomLayout } from "./room_layout/plan.js";
// LAY2: the one plan<->GLB/runtime mapping (coordinates.ts) and the GLB frame measure (glb-frame.ts).
export type {
  LocalAxis,
  PlanPoint,
  RoomGlbFrame,
  RoomSizeM,
  SupportKind,
} from "./room_layout/coordinates.js";
export {
  headingForDirection,
  isStandardRoomSize,
  ITEM_FRONT_LOCAL_AXIS,
  planDirectionToRuntime,
  planFrontDirectionRuntime,
  planHeadDirectionRuntime,
  plannedDoorRefusal,
  plannedDoorWallOffsetM,
  planToGlb,
  planToRoomLocal,
  planToRuntime,
  rotatePlanVector,
  SUPPORT_DECK_TOP_M,
  SUPPORT_HEAD_LOCAL_AXIS,
  supineHeadingForHeadDirection,
  yawForLocalAxis,
} from "./room_layout/coordinates.js";
export { measureRoomGlbFrame } from "./room_layout/glb-frame.js";
