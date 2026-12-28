/**
 * Public interface of @openclinxr/xr-humanoid-eye-schedule.
 *
 * Named lists, not `export *`. A star republishes a module wholesale, so a symbol added inside
 * becomes public with nobody deciding it should be. Extracted from
 * `@openclinxr/xr-humanoid-animation` (IS85 functional-decomposition pilot, 2026-12-27):
 * the animation package and the ui-xr isolated-eye lab consume these symbols in
 * production, and this package is declared an extracted package under the recursive
 * public-interface rules (see `public-interface-extracted-packages.json` in
 * architecture-rules) — every name below must keep a non-test consumer outside this
 * package. Internal schedule helpers (blink phase constants, rate, raw blink-interval and
 * raw bout-duration derivations, sample types) stay in `conversational-eye-schedule.ts`
 * unpublished.
 */
export type { HumanoidConversationEyeState } from "./conversational-eye-schedule.js";
export {
  humanoidEyeSchedulePhaseMs,
  sampleHumanoidBlinkSchedule,
  sampleHumanoidGazeBout,
} from "./conversational-eye-schedule.js";
