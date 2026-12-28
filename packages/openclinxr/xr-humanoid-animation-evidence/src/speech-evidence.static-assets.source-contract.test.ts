import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-humanoid-animation-evidence/src/speech-evidence.ts
 */
describe('static-assets source contract: speech-evidence', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./speech-evidence.ts', import.meta.url), 'utf8');
    expect(source).toContain("emotionSource: speech.emotionContext.source");
    expect(source).toContain("separate deforming 3D sleeves");
    expect(source).toContain("recordRuntimeHumanoidActingCueEvidence");
    expect(source).toContain("visible_runtime_mouth_shape_cue");
    expect(source).toContain("visible_runtime_eye_focus_cue");
    expect(source).toContain("visible_runtime_eyebrow_jaw_cheek_cue");
    expect(source).toContain("activeBodyMotionCueIds");
    expect(source).toContain("scenario_dialogue_body_lean_cue");
    expect(source).toContain("emotion_microstep_weight_shift_cue");
    expect(source).toContain("gltf_gaze_probe_clip_playing");
    expect(source).toContain("live_blueprint_dialogue_emotion_source");
    expect(source).toContain("blinkIntensity");
    expect(source).toContain("microSaccadeYaw");
    expect(source).toContain("activePhoneme");
  });
});
