import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/ui-route-shared/src/admin-api-client-types.ts
 */
describe('static-assets source contract: admin-api-client-types', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./admin-api-client-types.ts', import.meta.url), 'utf8');
    expect(source).toContain("case_definition_humanoid_runtime_handoff_metadata_only");
  });
});
