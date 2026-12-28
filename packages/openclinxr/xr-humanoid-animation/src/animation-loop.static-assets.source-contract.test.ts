import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-humanoid-animation/src/animation-loop.ts
 */
describe('static-assets source contract: animation-loop', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./animation-loop.ts', import.meta.url), 'utf8');
    expect(source).toContain("pediatricAsthmaActingOverlayForSlot");
    expect(source).toContain("pediatric_asthma_visible_work_of_breathing_idle_cue");
    expect(source).toContain("pediatric_patient_idle_gaze_alternates_parent_nurse_learner");
    expect(source).toContain("openClinXrBodyMotionCue");
    expect(source).toContain("scenario_dialogue_viseme_gaze_runtime");
  });
});
