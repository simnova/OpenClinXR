import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-scene-cues/src/trace-visuals.ts
 */
describe('static-assets source contract: trace-visuals', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./trace-visuals.ts', import.meta.url), 'utf8');
    expect(source).toContain("openClinXrBaseColorHex");
    expect(source).toContain("openClinXrVisualAlarmCue");
    expect(source).toContain("equipment-trace-active");
  });
});
