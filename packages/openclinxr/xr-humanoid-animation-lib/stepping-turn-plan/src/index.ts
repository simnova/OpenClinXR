/** Public interface of @xr-humanoid-animation-lib/stepping-turn-plan, a part of @openclinxr/xr-humanoid-animation. */
export { overridePlanWithBackwardFootfalls, planBackwardTurnFootfalls } from "./stepping-turn-backward-footfalls-mod.js";
export type { SteppingTurnPlan, SteppingTurnTargets } from "./stepping-turn-plan-mod.js";
export { planSteppingTurn, steppingTurnAt, steppingTurnLegScale } from "./stepping-turn-plan-mod.js";
export { readSteppingTurnEnabled, readSteppingTurnLegacyPin } from "./stepping-turn-query-flag-mod.js";
export type { SteppingPivotAnchor } from "./stepping-turn-slot-pivot-mod.js";
export { STEPPING_PIVOT_CAPTURE_HEIGHT_M, pivotSlotXzForSteppingFrame, steppingPivotWindowKey } from "./stepping-turn-slot-pivot-mod.js";
