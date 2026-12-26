/** LAY1 room-layout planner (pure, browser-safe); isolated from the station root like ./room-chain. */
export type { RoomLayoutCaseInput, RoomLayoutPlan, RoomLayoutPlacedItem } from "./room_layout/plan.js";
export { checkRoomLayoutPlan, deriveWorkingSpaces, planRoomLayout } from "./room_layout/plan.js";
