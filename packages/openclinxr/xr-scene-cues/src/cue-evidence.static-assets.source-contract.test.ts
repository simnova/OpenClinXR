import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-scene-cues/src/cue-evidence.ts
 */
describe('static-assets source contract: cue-evidence', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./cue-evidence.ts', import.meta.url), 'utf8');
    expect(source).toContain("pediatric_nebulizer_mask_readability_cue");
    expect(source).toContain("oxygen_wall_port_round_connector_cue");
    expect(source).toContain("pulse_ox_finger_clip_readability_cue");
    expect(source).toContain("low_translucent_pediatric_bed_rail_cue");
    expect(source).toContain("stableIwsdkLegacyObjectNameCount");
    expect(source).toContain("hardcodedEdPrefixLeakCount");
    expect(source).toContain("sampleScenarioPrefixedObjectNames");
  });
});
