import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-pose/src/clinical-idle-posture.ts
 */
describe('static-assets source contract: clinical-idle-posture', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./clinical-idle-posture.ts', import.meta.url), 'utf8');
    expect(source).toContain("applyHumanoidJointRotationsByAlias");
    expect(source).toContain("mixamorigleftarm");
    expect(source).toContain("arms_lowered_from_generator_bind_pose_cue");
    expect(source).toContain("bent_forearm_conversation_pose_cue");
  });
});
