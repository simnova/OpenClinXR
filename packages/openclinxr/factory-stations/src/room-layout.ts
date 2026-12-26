/** LAY1 room-layout planner (pure, browser-safe); isolated from the station root like ./room-chain. */
export type { RoomLayoutCaseInput, RoomLayoutPlan, RoomLayoutPlacedItem } from "./room_layout/plan.js";
export { checkRoomLayoutPlan, deriveWorkingSpaces, planRoomLayout } from "./room_layout/plan.js";
// LAY2: the one plan<->GLB/runtime mapping, published as ONE namespace name
// (roomLayoutCoordinates) plus the measured-frame type + measure function
// the REST built-bundle serving consumes. Internal callers import
// ./room_layout/coordinates.js directly.
export { roomLayoutCoordinates, type RoomGlbFrame } from "./room_layout/coordinates.js";
export { measureRoomGlbFrame } from "./room_layout/glb-frame.js";
