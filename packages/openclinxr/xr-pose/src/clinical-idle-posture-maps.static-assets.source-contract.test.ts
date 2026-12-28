import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-pose/src/clinical-idle-posture-maps.ts
 */
describe('static-assets source contract: clinical-idle-posture-maps', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./clinical-idle-posture-maps.ts', import.meta.url), 'utf8');
    expect(source).toContain("relaxed_arms_scenario_conversation_pose");
  });
});
