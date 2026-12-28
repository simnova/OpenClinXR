import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-scene-cues/src/scene-panels.ts
 */
describe('static-assets source contract: scene-panels', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./scene-panels.ts', import.meta.url), 'utf8');
    expect(source).toContain("CanvasTexture");
    expect(source).toContain("panel.mesh.position.set(-1.55, 2.62, -1.42)");
    expect(source).toContain("Bundle scenario:");
    expect(source).toContain("Station context:");
    expect(source).toContain("Actor roster:");
    expect(source).toContain("Equipment IDs:");
    expect(source).toContain("Dialogue turns:");
    expect(source).toContain("Room props:");
  });
});
