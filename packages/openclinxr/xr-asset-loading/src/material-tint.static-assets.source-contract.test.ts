import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-asset-loading/src/material-tint.ts
 */
describe('static-assets source contract: material-tint', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./material-tint.ts', import.meta.url), 'utf8');
    expect(source).toContain("preserve_anny_authored_skin_face_clothing_contrast");
    expect(source).toContain("runtime_actor_source_variant_clothing_color_without_overlay_mask");
    expect(source).toContain("runtime_actor_source_variant_hair_color_without_overlay_mask");
  });
});
