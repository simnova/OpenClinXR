import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-scene/src/learner-exam-form-boot.ts
 */
describe('static-assets source contract: learner-exam-form-boot', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./learner-exam-form-boot.ts', import.meta.url), 'utf8');
    expect(source).toContain("createLearnerExamFormRunState");
    expect(source).toContain("persistExamFormRunQueueSnapshot");
    expect(source).toContain("createMultiStationExamRuntime");
    expect(source).toContain("applyExamFormBootPresentation");
  });
});
