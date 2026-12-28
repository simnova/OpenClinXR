import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-locomotion/src/portal-trail.ts
 */
describe('static-assets source contract: portal-trail', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./portal-trail.ts', import.meta.url), 'utf8');
    expect(source).toContain("structured_examinee_locomotion_path_evidence");
    expect(source).toContain("examinee_runtime_position_ring_cue");
    expect(source).toContain("hidden_in_scene_only_visual_review_while_locomotion_evidence_remains_window_backed");
    expect(source).toContain("encounter-portal-dynamic-opening");
    expect(source).toContain("entered dynamic encounter");
    expect(source).toContain("portal started encounter");
    expect(source).toContain("hidden_after_portal_entry_so_reusable_note_shell_and_frame_do_not_occlude_dynamic_encounter_world");
    expect(source).toContain("exterior shell hidden");
    expect(source).toContain("portal_crossed_into_dynamic_encounter_world");
  });
});
