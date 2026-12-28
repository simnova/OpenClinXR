import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-capture-evidence/src/scene-asset-evidence.ts
 */
describe('static-assets source contract: scene-asset-evidence', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./scene-asset-evidence.ts', import.meta.url), 'utf8');
    expect(source).toContain("generated_humanoid_face_hair_eyes_scrubs_shoes_cue");
    expect(source).toContain("generated_humanoid_generator_native_front_orientation_preserved");
    expect(source).toContain("humanoid_interaction_target_decluttered");
    expect(source).toContain("generated_humanoid_facial_features_unobscured");
    expect(source).toContain("visible_runtime_mouth_eye_expression_cues");
    expect(source).toContain("role clips active");
    expect(source).toContain("affordance cues");
    expect(source).toContain("ragdoll_collision_proxy_cue");
    expect(source).toContain("humanoid-collision-probe-active-viseme-2026-05-23.json");
  });
});
