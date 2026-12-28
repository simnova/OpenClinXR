import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-scene/src/humanoid-runtime-asset-url.ts
 */
describe('static-assets source contract: humanoid-runtime-asset-url', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./humanoid-runtime-asset-url.ts', import.meta.url), 'utf8');
    expect(source).toContain("resolveLocalHumanoidRuntimeAssetFileName");
    expect(source).toContain(`/xr-assets/humanoids/\${resolveLocalHumanoidRuntimeAssetFileName(fileName)}`);
    expect(source).toContain(`/xr-assets/environment/\${resolveLocalEnvironmentRuntimeAssetFileName(fileName)}`);
    expect(source).toContain(`/xr-assets/medical-equipment/\${resolveLocalEquipmentRuntimeAssetFileName(fileName)}`);
  });
});
