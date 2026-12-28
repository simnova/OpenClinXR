import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-station/src/room-prop-geometry.ts
 */
describe('static-assets source contract: room-prop-geometry', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./room-prop-geometry.ts', import.meta.url), 'utf8');
    expect(source).toContain("openClinXrBaseY");
    expect(source).toContain("openClinXrRuntimeEquipmentAssetId");
    expect(source).toContain("runtime_scene_manifest_prop");
    expect(source).toContain("openClinXrRuntimeSceneManifestAffordanceCueIds");
    expect(source).toContain("room_prop_rendered_from_active_encounter_scene_manifest_not_hardcoded_shared_world");
  });
});
