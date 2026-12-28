import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/capability-gateway/src/asset-generation-jobs.ts
 */
describe('static-assets source contract: asset-generation-jobs', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./asset-generation-jobs.ts', import.meta.url), 'utf8');
    expect(source).toContain("case_definition_humanoid_performance_metadata_only");
    expect(source).toContain("dialogue_eye_micro_saccade_blink_cue");
    expect(source).toContain("generated_eyelid_blink_control_cue");
  });
});
