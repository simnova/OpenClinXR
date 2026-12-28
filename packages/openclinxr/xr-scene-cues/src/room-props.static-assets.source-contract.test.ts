import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-scene-cues/src/room-props.ts
 */
describe('static-assets source contract: room-props', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./room-props.ts', import.meta.url), 'utf8');
    expect(source).toContain("fallbackPositions[propIndex % fallbackPositions.length]");
    expect(source).toContain("hasVector3(prop.scale) ? prop.scale : { x: 0.42, y: 0.42, z: 0.42 }");
    expect(source).toContain("prop.label ?? prop.propId.replaceAll");
    expect(source).toContain("Array.isArray(prop.affordanceCueIds) ? prop.affordanceCueIds");
  });
});
