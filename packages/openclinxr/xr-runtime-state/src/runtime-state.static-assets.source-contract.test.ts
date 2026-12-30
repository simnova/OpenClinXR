import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * IS-91 Clause D: source-contract assertions moved from apps/ui-xr/src/static-assets.test.ts.
 * Owns: packages/openclinxr/xr-runtime-state/src/runtime-state.ts
 */
describe('static-assets source contract: runtime-state', () => {
  it('contains required runtime wiring strings', () => {
    const source = readFileSync(new URL('./runtime-state.ts', import.meta.url), 'utf8');
    expect(source).toContain("Phase 1 Full VR");
    expect(source).toContain("learner_scene_uses_local_fixture_until_runtime_visual_quest_gates_attach");
    expect(source).toContain("encounter_timer_elapsed_note_phase_started");
    expect(source).toContain("note_timer_elapsed_patient_note_required");
    expect(source).toContain("source_comparator_fixed_pose_sampled");
    expect(source).toContain("source_comparator_animation_suppressed");
    expect(source).toContain("xr_room_scale");
    expect(source).toContain("room_scale_keyboard_thumbstick_and_hand_gesture_dolly");
    expect(source).toContain("localHandMeshPath = \"/xr-hands/generic-hand/\"");
    expect(source).toContain("meshHandModelProfile = \"mesh\"");
    expect(source).toContain("meshHandRepresentationKind = \"mesh\"");
    expect(source).toContain("handGestureLocomotionOriginMeters");
    expect(source).toContain("handGestureRelativeOffsetMeters");
    expect(source).toContain("other_locomotion_source_active");
    expect(source).toContain("locomotionDiagnostics");
    expect(source).toContain("gamepadSources");
    expect(source).toContain("pinchDistanceMeters");
    expect(source).toContain("movementCrossedDeadzone");
    expect(source).toContain("path_shape_probe_only");
    expect(source).toContain("browser_reported_metadata_not_device_firmware_proof");
    expect(source).toContain("frame_stats_stale_or_unsampled");
    expect(source).toContain("Clipboard unavailable");
    expect(source).toContain("actorEquipmentMaterializationGate: RuntimeActorEquipmentMaterializationGateEvidence | null");
    expect(source).toContain("materializationEvidenceAttachmentSummary: RuntimeMaterializationEvidenceAttachmentSummary | null");
    expect(source).toContain("cameraFramingCue");
    expect(source).toContain("visualFidelityCueIds");
    expect(source).toContain("procedural_dialogue_expression_gaze_fallback");
    expect(source).toContain("procedural_idle_breathing_fallback");
    expect(source).toContain("gltf_animation_clips_playing");
    expect(source).toContain("gltf_role_animation_clip_playing");
    expect(source).toContain("activeRoleAnimationClipName");
    expect(source).toContain("caseDefinedHumanoidRuntimeHandoffRequiredSignalIds");
    expect(source).toContain("learner_runtime_asset_bundle_scene_manifest");
    expect(source).toContain("interactionCollisionEvidence");
    expect(source).toContain("runtime_proxy_cues_with_offline_rapier_gate");
    expect(source).toContain("humanoid_camera_framing_decluttered_three_actor_environment_review");
    expect(source).toContain('from "@xr-runtime-state-lib/iwsdk-smoke-plan"');
    expect(source).toContain("export { iwsdkStationSceneObjectNames, iwsdkStationSceneObjects };");
    expect(source).toContain("stationContextChiefConcern");
  });
});
