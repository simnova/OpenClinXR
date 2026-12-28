import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-trace-readiness/src/trace-panels.ts
 */
describe('static-assets source contract: trace-panels', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./trace-panels.ts', import.meta.url), 'utf8');
    expect(source).toContain("blocking ${evidence.blockingGateIds.join");
    expect(source).toContain("generated learner use blocked");
    expect(source).toContain("approvedLocalFixtureOnly");
    expect(source).toContain("summary.claimBoundary");
    expect(source).toContain("previewFramesObserved");
    expect(source).toContain("hand rep");
    expect(source).toContain("frameStatsFresh");
    expect(source).toContain("manualPerformanceDraft");
    expect(source).toContain("traceActionHandoffEvidence");
    expect(source).toContain("learner launch blocked");
    expect(source).toContain("actor/equipment materialization blocked");
    expect(source).toContain("materialization evidence slots");
  });
});
