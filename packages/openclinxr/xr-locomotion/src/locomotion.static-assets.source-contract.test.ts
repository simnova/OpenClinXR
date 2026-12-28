import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-locomotion/src/locomotion.ts
 */
describe('static-assets source contract: locomotion', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./locomotion.ts', import.meta.url), 'utf8');
    expect(source).toContain("readXrGamepadLocomotion");
    expect(source).toContain("readXrHandGestureLocomotion");
    expect(source).toContain("HAND_GESTURE_DWELL_MS");
    expect(source).toContain("HAND_PINCH_DISTANCE_THRESHOLD_METERS");
    expect(source).toContain("isXrHandPinching");
    expect(source).toContain("joints?.[\"thumb-tip\"]");
  });
});
