import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-trace-readiness/src/environment-trace.ts
 */
describe('static-assets source contract: environment-trace', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./environment-trace.ts', import.meta.url), 'utf8');
    expect(source).toContain("oxygen_wall_port_runtime_attention");
    expect(source).toContain("nebulizer_mask_runtime_attention");
    expect(source).toContain("work_of_breathing_runtime_attention");
    expect(source).toContain("inhaler_spacer_history_runtime_attention");
    expect(source).toContain("asthma_trigger_history_runtime_attention");
    expect(source).toContain("pediatric_escalation_runtime_attention");
    expect(source).toContain("urgent_family_support_runtime_attention");
    expect(source).toContain("pediatric_empathy_deescalation_runtime_attention");
    expect(source).toContain("child_parent_reassurance_runtime_attention");
    expect(source).toContain("patient_note_runtime_completion_attention");
    expect(source).toContain("faculty_review_handoff_runtime_attention");
    expect(source).toContain("oxygen_started");
    expect(source).toContain("bronchodilator_in_progress");
    expect(source).toContain("activePropIds");
    expect(source).toContain("environmentalRealismCueIds");
    expect(source).toContain("alarmCueMode");
    expect(source).toContain("environmentMotionCueMode");
    expect(source).toContain("deterministic_visual_pulse");
    expect(source).toContain("visual_only_no_audio");
    expect(source).toContain("local_trace_tied_environment_state");
    expect(source).toContain("floor_scuff_path_between_door_bed_monitor");
    expect(source).toContain("monitor_escalation_status_badge");
    expect(source).toContain("nurse_task_tray_workflow_cue");
    expect(source).toContain("monitor_lead_cable_run");
    expect(source).toContain("bed_wheel_lock_safety_cues");
  });
});
