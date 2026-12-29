import { describe, expect, it } from "vitest";
import {
  buildIwsdkCompatibilityContract,
  buildIwsdkMcpToolInventory,
  buildIwsdkMcpToolInventoryRequirement,
  buildIwsdkOperatorApprovalContract,
  buildIwsdkOperatorSteeringBlockers,
  buildIwsdkPackageMetadataDriftPolicies,
  buildIwsdkPreInstallPackagePolicy,
  buildIwsdkSidecarReadinessContract,
  buildIwsdkUiXrStationParityContract,
  buildIwsdkVerificationToolSelectionContract,
  buildIwsdkViteAiDevConfigContract,
  evaluateIwsdkAgentToolingEvidence,
  evaluateIwsdkAgentToolingLocalPreflightEvidence,
  evaluateIwsdkCompatibilityEvidence,
  evaluateIwsdkPackageMetadataDriftEvidence,
  evaluateIwsdkPreInstallPackageSelection,
  evaluateIwsdkSpikeMetrics,
  evaluateIwsdkWorkspacePosture,
  type IwsdkAgentToolingEvidence,
} from "@openclinxr/iwsdk-spike";

describe("IWSDK spike plan", () => {
  it("declares IWSDK blockers that require operator steering before unattended execution", () => {
    const blockers = buildIwsdkOperatorSteeringBlockers();

    expect(blockers).toEqual([
      expect.objectContaining({
        id: "iwsdk-quest-foreground-frame-pacing",
        operatorQuestionText: "Quest foreground performance capture",
        blockedAction: "foreground Quest frame pacing",
      }),
    ]);
    expect(blockers.map((blocker) => blocker.id)).not.toContain("iwsdk-install-backed-sidecar-approval");
    expect(blockers.map((blocker) => blocker.id)).not.toContain("iwsdk-reference-warmup-download-approval");
    expect(blockers.map((blocker) => blocker.id)).not.toContain("iwsdk-hzdb-legal-procurement-approval");
  });

  it("records Patrick's IWSDK reference warmup and hzdb approvals without permitting production installs", () => {
    expect(buildIwsdkOperatorApprovalContract()).toEqual({
      status: "operator_approved_with_sidecar_gates",
      approvedAt: "2026-05-04",
      approvals: [
        {
          id: "iwsdk-reference-warmup-download-approval",
          approvedScope: [
            "local_reference_model_and_corpus_warmup",
            "package_managed_pnpm_equivalent_to_npx",
            "no_paid_cloud_or_third_party_api_usage",
          ],
          npmResolution: {
            requestedPackage: "iwsdk",
            requestedPackageFound: false,
            resolvedPackage: "@iwsdk/reference",
            resolvedVersion: "0.3.2",
            resolvedBin: "iwsdk-reference",
            license: "MIT",
            dependencies: ["@huggingface/transformers", "@modelcontextprotocol/sdk", "tar"],
          },
          pnpmEquivalentCandidate: "pnpm dlx @iwsdk/reference@0.3.2 iwsdk-reference warmup",
          remainingGates: [
            "validate_iwsdk_reference_cli_help_before_warmup",
            "record_model_and_corpus_download_size",
            "record_cache_location",
            "keep_reference_assets_out_of_git",
          ],
        },
        {
          id: "iwsdk-phase2-devtools-approval",
          approvedScope: [
            "sidecar_only_vite_plugin_dev_install",
            "local_adapter_sync_and_mcp_inventory_evidence",
            "explicit_approved_phase2_devtools_posture_gate",
          ],
          npmResolution: {
            resolvedPackage: "@iwsdk/vite-plugin-dev",
            resolvedVersion: "0.3.1",
            license: "MIT",
          },
          remainingGates: [
            "install_only_inside_apps_ui_xr_iwsdk_spike",
            "run_workspace_posture_with_approved_phase2_devtools",
            "record_adapter_sync_rollback_path",
            "keep_production_apps_ui_xr_free_of_iwsdk_dependencies",
          ],
        },
        {
          id: "iwsdk-hzdb-legal-procurement-approval",
          approvedScope: [
            "package_terms_and_npm_metadata_posture",
            "quest_device_management_scope",
            "asset_library_lookup_behavior",
          ],
          npmResolution: {
            resolvedPackage: "@meta-quest/hzdb",
            resolvedVersion: "1.1.0",
            resolvedBin: "hzdb",
            license: "UNLICENSED",
          },
          remainingGates: [
            "install_only_inside_approved_iwsdk_sidecar",
            "do_not_add_to_production_manifests",
            "record_runtime_device_management_behavior",
            "record_any_asset_library_lookup_network_behavior",
          ],
        },
      ],
      stillBlockedActions: [
        "floating npx iwsdk reference warmup",
        "workspace manifest install of @meta-quest/hzdb outside approved sidecar",
        "committed @meta-quest/hzdb lockfile state before sidecar approval",
        "workspace manifest install of @iwsdk/vite-plugin-dev outside apps/arena/ui-xr-iwsdk-spike",
        "production runtime adoption of optional IWSDK MCP servers",
      ],
    });
  });

  it("defines a no-install XR verification tool-selection contract for browser, Quest CDP, and IWSDK MCP evidence", () => {
    const contract = buildIwsdkVerificationToolSelectionContract();

    expect(contract.status).toBe("contract_only");
    expect(contract.toolContracts).toEqual([
      expect.objectContaining({
        toolId: "browser_use_playwright",
        posture: "default_local",
        sourceRecordIds: ["src-local-hardware-spike-2026-05-03"],
        canSupportClaims: ["desktop_fallback_rendered", "webgl_canvas_nonblank", "trace_controls_advance"],
        cannotSupportClaims: expect.arrayContaining(["foreground_quest_frame_pacing", "controller_latency_on_headset"]),
      }),
      expect.objectContaining({
        toolId: "quest_cdp",
        posture: "device_cdp",
        sourceRecordIds: [
          "src-chrome-android-remote-debugging-2026",
          "src-cognitive3d-webxr-quest-dev-setup-2026",
          "src-local-hardware-spike-2026-05-03",
        ],
        canSupportClaims: ["quest_browser_shell_loaded", "quest_webxr_feature_detected", "quest_trace_controls_advance"],
        cannotSupportClaims: expect.arrayContaining(["foreground_quest_frame_pacing"]),
      }),
      expect.objectContaining({
        toolId: "iwsdk_mcp_future",
        posture: "approved_sidecar_only",
        sourceRecordIds: [
          "src-iwsdk-ai-docs-2026",
          "src-iwsdk-local-spike-2026-05-04",
          "src-openclinxr-iwsdk-spike-plan-2026-05-04",
        ],
        canSupportClaims: [
          "emulated_xr_session_ready",
          "mcp_scene_hierarchy_matches_station_contract",
          "emulated_controller_select_advances_trace",
        ],
        cannotSupportClaims: expect.arrayContaining(["physical_quest_comfort", "foreground_quest_frame_pacing"]),
        blockedUntil: expect.arrayContaining(["phase_1_runtime_shell_metrics_pass"]),
      }),
      expect.objectContaining({
        toolId: "manual_quest_foreground",
        posture: "manual_physical_device",
        sourceRecordIds: ["src-local-hardware-spike-2026-05-03"],
        canSupportClaims: [
          "foreground_quest_frame_pacing",
          "controller_latency_on_headset",
          "physical_quest_comfort",
          "in_headset_text_readability",
        ],
        cannotSupportClaims: [],
      }),
    ]);
    expect(contract.evidenceLadder.map((step) => step.toolId)).toEqual([
      "browser_use_playwright",
      "quest_cdp",
      "iwsdk_mcp_future",
      "manual_quest_foreground",
    ]);
    expect(contract.blockers).toEqual([
      "tool_selection:iwsdk_mcp_future_blocked_until_sidecar",
      "tool_selection:manual_quest_foreground_required_for_production_readiness",
    ]);
  });

  it("does not allow browser automation or IWSDK MCP emulation to satisfy foreground Quest claims", () => {
    const contract = buildIwsdkVerificationToolSelectionContract();
    const toolsForClaim = (claim: string) =>
      contract.toolContracts
        .filter((tool) => tool.canSupportClaims.some((supported) => supported === claim))
        .map((tool) => tool.toolId);
    expect(toolsForClaim("foreground_quest_frame_pacing")).toEqual(["manual_quest_foreground"]);
    expect(toolsForClaim("quest_browser_shell_loaded")).toEqual(["quest_cdp"]);
    expect(toolsForClaim("mcp_scene_hierarchy_matches_station_contract")).toEqual(["iwsdk_mcp_future"]);
  });

  it("records the exact IWSDK MCP tool inventory by category", () => {
    const inventory = buildIwsdkMcpToolInventory();

    expect(inventory.sourceRecordIds).toEqual(["src-iwsdk-ai-docs-2026"]);
    expect(inventory.categories).toEqual([
      {
        category: "session",
        tools: ["xr_get_session_status", "xr_accept_session", "xr_end_session"],
      },
      {
        category: "transforms",
        tools: ["xr_get_transform", "xr_set_transform", "xr_look_at", "xr_animate_to"],
      },
      {
        category: "input_mode",
        tools: ["xr_set_input_mode", "xr_set_connected"],
      },
      {
        category: "select_trigger",
        tools: ["xr_get_select_value", "xr_set_select_value", "xr_select"],
      },
      {
        category: "gamepad",
        tools: ["xr_get_gamepad_state", "xr_set_gamepad_state"],
      },
      {
        category: "device_state",
        tools: ["xr_get_device_state", "xr_set_device_state"],
      },
      {
        category: "browser",
        tools: ["browser_screenshot", "browser_get_console_logs", "browser_reload_page"],
      },
      {
        category: "scene",
        tools: ["scene_get_hierarchy", "scene_get_object_transform"],
      },
      {
        category: "ecs",
        tools: [
          "ecs_pause",
          "ecs_resume",
          "ecs_step",
          "ecs_query_entity",
          "ecs_find_entities",
          "ecs_list_systems",
          "ecs_list_components",
          "ecs_toggle_system",
          "ecs_set_component",
          "ecs_snapshot",
          "ecs_diff",
        ],
      },
    ]);
    expect(inventory.allToolNames).toHaveLength(32);
    expect(new Set(inventory.allToolNames).size).toBe(32);
  });

  it("requires the IWSDK 32-tool MCP inventory before agent tooling readiness is claimed", () => {
    expect(buildIwsdkMcpToolInventoryRequirement()).toEqual({
      expectedToolCount: 32,
      sourceRecordIds: ["src-iwsdk-ai-docs-2026"],
      expectedToolNames: buildIwsdkMcpToolInventory().allToolNames,
      requiredCategories: [
        "session",
        "transforms",
        "input_mode",
        "select_trigger",
        "gamepad",
        "device_state",
        "browser",
        "scene",
        "ecs",
      ],
      minimalSmokeSubset: [
        "xr_get_session_status",
        "xr_accept_session",
        "browser_screenshot",
        "scene_get_hierarchy",
        "xr_select",
        "browser_get_console_logs",
      ],
      readinessBlockersWhenMissing: [
        "mcp_tool_inventory_count_not_recorded",
        "mcp_tool_names_not_recorded",
        "mcp_expected_tool_missing",
        "mcp_unknown_tool_present",
        "mcp_required_category_missing",
        "mcp_smoke_subset_not_validated",
      ],
    });
  });

  it("reports concrete blockers when IWSDK browser evidence is incomplete or contradicts the selected mode", () => {
    const valid: IwsdkAgentToolingEvidence = {
      adapterSyncRecorded: true,
      toolCount: 32,
      coveredCategories: [
        "session",
        "transforms",
        "input_mode",
        "select_trigger",
        "gamepad",
        "device_state",
        "browser",
        "scene",
        "ecs",
      ],
      validatedSmokeTools: [
        "xr_get_session_status",
        "xr_accept_session",
        "browser_screenshot",
        "scene_get_hierarchy",
        "xr_select",
        "browser_get_console_logs",
      ],
      observedToolNames: buildIwsdkMcpToolInventory().allToolNames,
      mcpRuntimeRegistered: true,
      sceneHierarchyContainsRequiredObjects: true,
      ecsRuntimeQueryable: true,
      optionalServerActions: [],
    };
    const incomplete = evaluateIwsdkAgentToolingEvidence({
      ...valid,
      managedBrowserEvidence: {
        mode: "agent",
        managedBrowserReady: false,
        managedSessionId: "same-session",
        normalBrowserOpened: true,
        normalSessionId: "same-session",
        managedDevUiVisible: true,
        normalDevUiVisible: false,
      },
    });
    expect(incomplete.readyForAgentTooling).toBe(false);
    expect(incomplete.blockers).toEqual(
      expect.arrayContaining([
        "managed_browser:missing_runtime_url",
        "managed_browser:managed_browser_not_ready",
        "managed_browser:normal_browser_session_not_independent",
        "managed_browser:missing_agent_fixed_screenshot_size",
        "managed_browser:managed_devui_should_be_off",
        "managed_browser:normal_devui_should_be_on",
      ]),
    );
    const contradicting = evaluateIwsdkAgentToolingEvidence({
      ...valid,
      managedBrowserEvidence: {
        mode: "collaborate",
        runtimeUrl: "http://127.0.0.1:5181",
        managedBrowserReady: true,
        managedSessionId: "managed-session",
        normalBrowserOpened: true,
        managedDevUiVisible: false,
      },
    });
    expect(contradicting.blockers).toEqual(
      expect.arrayContaining([
        "managed_browser:normal_browser_should_not_open_automatically",
        "managed_browser:managed_devui_should_be_on",
      ]),
    );
  });

  it("blocks aggregate IWSDK agent-tooling readiness until adapter, tool inventory, smoke tools, and browser evidence pass", () => {
    expect(evaluateIwsdkAgentToolingEvidence({
      adapterSyncRecorded: false,
      toolCount: 31,
      coveredCategories: [
        "session",
        "transforms",
        "input_mode",
        "select_trigger",
        "gamepad",
        "device_state",
        "browser",
        "scene",
      ],
      validatedSmokeTools: [
        "xr_get_session_status",
        "xr_accept_session",
        "browser_screenshot",
        "scene_get_hierarchy",
        "xr_select",
      ],
      managedBrowserEvidence: {
        mode: "agent",
        runtimeUrl: "http://127.0.0.1:5181",
        managedBrowserReady: true,
        managedSessionId: "managed-session",
        normalBrowserOpened: true,
        normalSessionId: "normal-session",
        managedDevUiVisible: false,
        normalDevUiVisible: true,
      },
      optionalServerActions: [],
    })).toEqual({
      readyForAgentTooling: false,
      blockers: [
        "adapter_sync_not_recorded",
        "ecs_runtime_not_queryable",
        "managed_browser:missing_agent_fixed_screenshot_size",
        "mcp_required_category_missing_ecs",
        "mcp_runtime_not_registered",
        "mcp_smoke_tool_not_validated_browser_get_console_logs",
        "mcp_tool_inventory_count_not_32",
        "mcp_tool_names_not_recorded",
        "scene_hierarchy_required_objects_not_confirmed",
      ],
    });
  });

  it("uses a single local sidecar blocker when Phase 2 devtools are not installed", () => {
    expect(evaluateIwsdkAgentToolingEvidence({
      phase2DevtoolsConfiguredInSidecar: false,
      adapterSyncRecorded: false,
      toolCount: 0,
      coveredCategories: [],
      validatedSmokeTools: [],
      optionalServerActions: [],
    })).toEqual({
      readyForAgentTooling: false,
      blockers: ["phase2_devtools_not_installed_in_sidecar"],
    });
  });

  it("treats exact stdio MCP inventory as a local preflight without claiming full agent tooling", () => {
    const inventory = buildIwsdkMcpToolInventory();
    const evidence: IwsdkAgentToolingEvidence = {
      phase2DevtoolsConfiguredInSidecar: true,
      adapterSyncRecorded: false,
      toolCount: inventory.allToolNames.length,
      coveredCategories: inventory.categories.map((category) => category.category),
      validatedSmokeTools: [],
      observedToolNames: inventory.allToolNames,
      mcpRuntimeRegistered: false,
      sceneHierarchyContainsRequiredObjects: false,
      ecsRuntimeQueryable: false,
      optionalServerActions: [],
    };

    expect(evaluateIwsdkAgentToolingLocalPreflightEvidence(evidence)).toEqual({
      readyForLocalAgentToolingPreflight: true,
      blockers: [],
      notEvidenceFor: [
        "adapter_sync_completed",
        "mcp_runtime_registered",
        "managed_browser_ready",
        "mcp_smoke_tools_validated",
        "scene_hierarchy_query_passed",
        "ecs_runtime_query_passed",
        "xr_session_smoke_passed",
        "physical_quest_readiness",
        "production_runtime_readiness",
      ],
    });
    expect(evaluateIwsdkAgentToolingEvidence(evidence)).toEqual({
      readyForAgentTooling: false,
      blockers: [
        "adapter_sync_not_recorded",
        "ecs_runtime_not_queryable",
        "mcp_runtime_not_registered",
        "mcp_smoke_tool_not_validated_browser_get_console_logs",
        "mcp_smoke_tool_not_validated_browser_screenshot",
        "mcp_smoke_tool_not_validated_scene_get_hierarchy",
        "mcp_smoke_tool_not_validated_xr_accept_session",
        "mcp_smoke_tool_not_validated_xr_get_session_status",
        "mcp_smoke_tool_not_validated_xr_select",
        "missing_managed_browser_evidence",
        "scene_hierarchy_required_objects_not_confirmed",
      ],
    });
  });

  it("keeps local IWSDK preflight blocked for inventory drift and optional server actions", () => {
    const observedToolNames = buildIwsdkMcpToolInventory().allToolNames.filter((tool) => tool !== "ecs_diff");

    expect(evaluateIwsdkAgentToolingLocalPreflightEvidence({
      phase2DevtoolsConfiguredInSidecar: true,
      adapterSyncRecorded: false,
      toolCount: 32,
      coveredCategories: [
        "session",
        "transforms",
        "input_mode",
        "select_trigger",
        "gamepad",
        "device_state",
        "browser",
        "scene",
        "ecs",
      ],
      validatedSmokeTools: [],
      observedToolNames: [...observedToolNames, "xr_unexpected_future_tool"],
      optionalServerActions: ["npx iwsdk reference warmup"],
    })).toEqual({
      readyForLocalAgentToolingPreflight: false,
      blockers: [
        "mcp_tool_missing_ecs_diff",
        "mcp_tool_unknown_xr_unexpected_future_tool",
        "optional_mcp_server_action_blocked:npx iwsdk reference warmup",
      ],
      notEvidenceFor: [
        "adapter_sync_completed",
        "mcp_runtime_registered",
        "managed_browser_ready",
        "mcp_smoke_tools_validated",
        "scene_hierarchy_query_passed",
        "ecs_runtime_query_passed",
        "xr_session_smoke_passed",
        "physical_quest_readiness",
        "production_runtime_readiness",
      ],
    });
  });

  it("keeps optional reference and hzdb server actions as blockers inside aggregate agent-tooling evidence", () => {
    expect(evaluateIwsdkAgentToolingEvidence({
      adapterSyncRecorded: true,
      toolCount: 32,
      coveredCategories: [
        "session",
        "transforms",
        "input_mode",
        "select_trigger",
        "gamepad",
        "device_state",
        "browser",
        "scene",
        "ecs",
      ],
      validatedSmokeTools: [
        "xr_get_session_status",
        "xr_accept_session",
        "browser_screenshot",
        "scene_get_hierarchy",
        "xr_select",
        "browser_get_console_logs",
      ],
      observedToolNames: buildIwsdkMcpToolInventory().allToolNames,
      managedBrowserEvidence: {
        mode: "agent",
        runtimeUrl: "http://127.0.0.1:5181",
        managedBrowserReady: true,
        managedSessionId: "managed-session",
        normalBrowserOpened: true,
        normalSessionId: "normal-session",
        screenshotWidth: 500,
        screenshotHeight: 500,
        managedDevUiVisible: false,
        normalDevUiVisible: true,
      },
      mcpRuntimeRegistered: true,
      sceneHierarchyContainsRequiredObjects: true,
      ecsRuntimeQueryable: true,
      optionalServerActions: ["npx iwsdk reference warmup", "install @meta-quest/hzdb"],
    })).toEqual({
      readyForAgentTooling: false,
      blockers: [
        "optional_mcp_server_action_blocked:install @meta-quest/hzdb",
        "optional_mcp_server_action_blocked:npx iwsdk reference warmup",
      ],
    });
  });

  it("requires captured IWSDK MCP tool names instead of trusting only the 32-tool count", () => {
    const observedToolNames = buildIwsdkMcpToolInventory().allToolNames.filter((tool) => tool !== "ecs_diff");

    expect(evaluateIwsdkAgentToolingEvidence({
      adapterSyncRecorded: true,
      toolCount: 32,
      coveredCategories: [
        "session",
        "transforms",
        "input_mode",
        "select_trigger",
        "gamepad",
        "device_state",
        "browser",
        "scene",
        "ecs",
      ],
      validatedSmokeTools: [
        "xr_get_session_status",
        "xr_accept_session",
        "browser_screenshot",
        "scene_get_hierarchy",
        "xr_select",
        "browser_get_console_logs",
      ],
      observedToolNames: [...observedToolNames, "xr_unexpected_future_tool"],
      managedBrowserEvidence: {
        mode: "agent",
        runtimeUrl: "http://127.0.0.1:5181",
        managedBrowserReady: true,
        managedSessionId: "managed-session",
        normalBrowserOpened: true,
        normalSessionId: "normal-session",
        screenshotWidth: 500,
        screenshotHeight: 500,
        managedDevUiVisible: false,
        normalDevUiVisible: true,
      },
      mcpRuntimeRegistered: true,
      sceneHierarchyContainsRequiredObjects: true,
      ecsRuntimeQueryable: true,
      optionalServerActions: [],
    })).toEqual({
      readyForAgentTooling: false,
      blockers: [
        "mcp_tool_missing_ecs_diff",
        "mcp_tool_unknown_xr_unexpected_future_tool",
      ],
    });
  });

  it("marks aggregate IWSDK agent-tooling evidence ready only when all contract slices pass", () => {
    expect(evaluateIwsdkAgentToolingEvidence({
      adapterSyncRecorded: true,
      toolCount: 32,
      coveredCategories: [
        "session",
        "transforms",
        "input_mode",
        "select_trigger",
        "gamepad",
        "device_state",
        "browser",
        "scene",
        "ecs",
      ],
      validatedSmokeTools: [
        "xr_get_session_status",
        "xr_accept_session",
        "browser_screenshot",
        "scene_get_hierarchy",
        "xr_select",
        "browser_get_console_logs",
      ],
      observedToolNames: buildIwsdkMcpToolInventory().allToolNames,
      managedBrowserEvidence: {
        mode: "agent",
        runtimeUrl: "http://127.0.0.1:5181",
        managedBrowserReady: true,
        managedSessionId: "managed-session",
        normalBrowserOpened: true,
        normalSessionId: "normal-session",
        screenshotWidth: 500,
        screenshotHeight: 500,
        managedDevUiVisible: false,
        normalDevUiVisible: true,
      },
      mcpRuntimeRegistered: true,
      sceneHierarchyContainsRequiredObjects: true,
      ecsRuntimeQueryable: true,
      optionalServerActions: [],
    })).toEqual({
      readyForAgentTooling: true,
      blockers: [],
    });
  });

  it("requires MCPRuntime, scene, and ECS hooks before treating tool inventory as meaningful", () => {
    expect(evaluateIwsdkAgentToolingEvidence({
      adapterSyncRecorded: true,
      toolCount: 32,
      coveredCategories: [
        "session",
        "transforms",
        "input_mode",
        "select_trigger",
        "gamepad",
        "device_state",
        "browser",
        "scene",
        "ecs",
      ],
      validatedSmokeTools: [
        "xr_get_session_status",
        "xr_accept_session",
        "browser_screenshot",
        "scene_get_hierarchy",
        "xr_select",
        "browser_get_console_logs",
      ],
      observedToolNames: buildIwsdkMcpToolInventory().allToolNames,
      managedBrowserEvidence: {
        mode: "agent",
        runtimeUrl: "http://127.0.0.1:5181",
        managedBrowserReady: true,
        managedSessionId: "managed-session",
        normalBrowserOpened: true,
        normalSessionId: "normal-session",
        screenshotWidth: 500,
        screenshotHeight: 500,
        managedDevUiVisible: false,
        normalDevUiVisible: true,
      },
      optionalServerActions: [],
    })).toEqual({
      readyForAgentTooling: false,
      blockers: [
        "ecs_runtime_not_queryable",
        "mcp_runtime_not_registered",
        "scene_hierarchy_required_objects_not_confirmed",
      ],
    });
  });

  it("records the @iwsdk/reference docs-vs-npm metadata drift before any reference warmup", () => {
    const policies = buildIwsdkPackageMetadataDriftPolicies();

    expect(policies).toEqual([
      {
        packageName: "@iwsdk/reference",
        docsVersion: "0.3.1",
        npmLatestVersion: "0.3.2",
        sourceRecordIds: ["src-iwsdk-ai-docs-2026", "src-iwsdk-npm-metadata-2026-05-04"],
        impact: "Do not run reference warmup until the exact package version, docs version, model/corpus payload, and cache path are revalidated together.",
        blockedActions: ["npx iwsdk reference warmup"],
        requiredResolutionEvidence: [
          "docs_and_npm_versions_match_or_exact_pin_is_approved",
          "model_and_corpus_download_size_recorded",
          "cache_location_recorded",
          "operator_approval_for_model_and_corpus_downloads",
        ],
      },
    ]);
  });

  it("blocks unattended reference warmup when package metadata versions drift", () => {
    expect(evaluateIwsdkPackageMetadataDriftEvidence({
      packageName: "@iwsdk/reference",
      docsVersion: "0.3.1",
      npmLatestVersion: "0.3.2",
    })).toEqual({
      readyForUnattendedUse: false,
      blockers: ["package_metadata_drift:@iwsdk/reference:docs_0.3.1_npm_0.3.2"],
    });
  });

  it("accepts package metadata only when docs and npm versions align", () => {
    expect(evaluateIwsdkPackageMetadataDriftEvidence({
      packageName: "@iwsdk/reference",
      docsVersion: "0.3.2",
      npmLatestVersion: "0.3.2",
    })).toEqual({
      readyForUnattendedUse: true,
      blockers: [],
    });
  });

  it("defines the future IWSDK Vite AI config contract for Codex and Quest 3 emulation", () => {
    const contract = buildIwsdkViteAiDevConfigContract();

    expect(contract.status).toBe("phase_2_after_sidecar_shell");
    expect(contract.sourceRecordIds).toEqual(["src-iwsdk-ai-docs-2026"]);
    expect(contract.packageName).toBe("@iwsdk/vite-plugin-dev");
    expect(contract.requiredOptions).toEqual({
      emulatorDevice: "metaQuest3",
      aiMode: "agent",
      aiTools: ["codex"],
      screenshotSize: { width: 500, height: 500 },
      verbose: true,
    });
    expect(contract.viteConfigSnippet).toContain("iwsdkDev({");
    expect(contract.viteConfigSnippet).toContain("emulator: { device: 'metaQuest3' }");
    expect(contract.viteConfigSnippet).toContain("ai: { mode: 'agent', tools: ['codex'], screenshotSize: { width: 500, height: 500 } }");
    expect(contract.requiredEvidence).toEqual([
      "vite_config_uses_iwsdk_dev_plugin",
      "ai_tools_includes_codex",
      "agent_mode_selected_for_unattended_runs",
      "quest3_emulator_selected",
      "screenshot_size_bounded",
      "adapter_sync_generates_codex_config",
      "runtime_status_records_browser_command_ready",
    ]);
    expect(contract.blockedUntil).toEqual([
      "phase_1_runtime_shell_metrics_pass",
      "license_review_accepts_phase_2_transitive_dependency_posture",
    ]);
    expect(contract.doNotRunUnattended).toEqual([
      "npx iwsdk reference warmup",
      "install @meta-quest/hzdb",
    ]);
  });

  it("defines an executable IWSDK Vite/Node/Rolldown compatibility contract", () => {
    const contract = buildIwsdkCompatibilityContract();

    expect(contract).toEqual({
      sourceRecordIds: ["src-iwsdk-npm-metadata-2026-05-04", "src-iwsdk-local-spike-2026-05-04"],
      packageName: "@iwsdk/vite-plugin-dev",
      packageVersion: "0.5.1",
      requiredNodeMajor: 22,
      openclinxrViteMajor: 8,
      iwsdkVitePluginPeerRange: "^7.0.0",
      requiredEvidence: [
        "vite_plugin_peer_range_accepts_openclinxr_vite_major",
        "node_runtime_major_22",
        "node_runtime_path_recorded",
        "rolldown_native_binding_load_recorded",
      ],
    });
  });

  it("blocks IWSDK phase 2 agent tooling when the Vite peer range does not cover OpenClinXR's Vite major", () => {
    expect(evaluateIwsdkCompatibilityEvidence({
      openclinxrViteMajor: 8,
      iwsdkVitePluginPeerRange: "^7.0.0",
      nodeMajor: 22,
      nodeRuntimePath: "/Users/patrick/.nvm/versions/node/v22.19.0/bin/node",
      rolldownNativeBindingLoaded: true,
    })).toEqual({
      readyForPhase2AgentDevtools: false,
      blockers: ["vite_plugin_peer_range_does_not_accept_openclinxr_vite_major"],
    });
  });

  it("accepts IWSDK phase 2 compatibility evidence only when all runtime gates are proven", () => {
    expect(evaluateIwsdkCompatibilityEvidence({
      openclinxrViteMajor: 8,
      iwsdkVitePluginPeerRange: "^7.0.0 || ^8.0.0",
      nodeMajor: 22,
      nodeRuntimePath: "/Users/patrick/.nvm/versions/node/v22.19.0/bin/node",
      rolldownNativeBindingLoaded: true,
    })).toEqual({
      readyForPhase2AgentDevtools: true,
      blockers: [],
    });
  });

  it("reports missing compatibility evidence as separate remediation blockers", () => {
    expect(evaluateIwsdkCompatibilityEvidence({})).toEqual({
      readyForPhase2AgentDevtools: false,
      blockers: [
        "missing_openclinxr_vite_major",
        "missing_iwsdk_vite_plugin_peer_range",
        "missing_node_major",
        "missing_node_runtime_path",
        "rolldown_native_binding_not_loaded",
      ],
    });
  });

  it("records the approved IWSDK sidecar as promoted for validation but not production-ready", () => {
    expect(buildIwsdkSidecarReadinessContract()).toEqual({
      sidecarAppRoot: "apps/arena/ui-xr-iwsdk-spike/",
      currentState: "phase_2_validation_sidecar_promoted",
      runnable: true,
      approvedProposal: "proposals/approved/proposal-iwsdk-sidecar-install.md",
      approvedPackages: [
        "@iwsdk/core@0.5.1",
        "@iwsdk/xr-input@0.5.1",
        "@iwsdk/vite-plugin-dev@0.5.1",
        "@iwsdk/vite-plugin-uikitml@0.4.2",
        "three@0.184.0",
      ],
      remainingProductionBlockers: [
        "vite_plugin_peer_range_does_not_accept_openclinxr_vite_major",
        "manual_quest_foreground_frame_pacing",
        "production_runtime_contract_madr_not_approved",
      ],
    });
  });

  it("defines pre-install package policy for the first IWSDK sidecar dependency proposal", () => {
    expect(buildIwsdkPreInstallPackagePolicy()).toEqual({
      exactVersionRequired: true,
      allowedFirstSlicePackages: ["@iwsdk/core", "@iwsdk/xr-input", "@iwsdk/scene-composition"],
      reviewRequiredPackages: [
        "@iwsdk/glxf",
        "@iwsdk/locomotor",
        "@iwsdk/vite-plugin-dev",
        "@iwsdk/vite-plugin-gltf-optimizer",
        "@iwsdk/vite-plugin-uikitml",
        "@iwsdk/vite-plugin-metaspatial",
      ],
      blockedPackages: ["@iwsdk/create", "@iwsdk/reference", "@iwsdk/starter-assets", "@meta-quest/hzdb"],
      blockedTransitivePackages: ["@img/sharp-libvips-darwin-arm64"],
      blockedLicenseExpressions: ["AGPL", "GPL", "LGPL", "UNLICENSED", "Unknown"],
      requiredPackageManagerControls: ["pin_exact_versions", "pin_three_override", "record_pnpm_audit", "record_license_policy_report"],
      requiredTransitivePackagesByPackageName: {
        "@iwsdk/core": [
          "@babylonjs/havok",
          "@iwsdk/glxf",
          "@iwsdk/locomotor",
          "@iwsdk/xr-input",
          "@pmndrs/handle",
          "@pmndrs/pointer-events",
          "@pmndrs/uikit",
          "@pmndrs/uikitml",
          "@preact/signals-core",
          "elics",
          "three",
          "three-mesh-bvh",
        ],
      },
    });
  });

  it("accepts a pinned first-slice IWSDK package selection before installation", () => {
    expect(evaluateIwsdkPreInstallPackageSelection([
      {
        name: "@iwsdk/core",
        version: "0.3.1",
        license: "MIT",
        transitivePackages: [
          "@babylonjs/havok",
          "@iwsdk/glxf",
          "@iwsdk/locomotor",
          "@iwsdk/xr-input",
          "@pmndrs/handle",
          "@pmndrs/pointer-events",
          "@pmndrs/uikit",
          "@pmndrs/uikitml",
          "@preact/signals-core",
          "elics",
          "three",
          "three-mesh-bvh",
        ],
        transitivePackageLicenses: {
          "@babylonjs/havok": "Apache-2.0",
          "@iwsdk/glxf": "MIT",
          "@iwsdk/locomotor": "MIT",
          "@iwsdk/xr-input": "MIT",
          "@pmndrs/handle": "MIT",
          "@pmndrs/pointer-events": "MIT",
          "@pmndrs/uikit": "MIT",
          "@pmndrs/uikitml": "MIT",
          "@preact/signals-core": "MIT",
          elics: "MIT",
          three: "MIT",
          "three-mesh-bvh": "MIT",
        },
      },
      { name: "@iwsdk/xr-input", version: "0.3.1", license: "MIT", transitivePackages: [] },
    ])).toEqual({
      readyToInstallInSidecar: true,
      blockers: [],
      reviewWarnings: [],
    });
  });

  it("blocks a first-slice IWSDK package selection when core transitive package evidence is incomplete", () => {
    expect(evaluateIwsdkPreInstallPackageSelection([
      { name: "@iwsdk/core", version: "0.3.1", license: "MIT", transitivePackages: ["three"] },
      { name: "@iwsdk/xr-input", version: "0.3.1", license: "MIT", transitivePackages: [] },
    ])).toEqual({
      readyToInstallInSidecar: false,
      blockers: [
        "@iwsdk/core:missing_required_transitive_@babylonjs/havok",
        "@iwsdk/core:missing_required_transitive_@iwsdk/glxf",
        "@iwsdk/core:missing_required_transitive_@iwsdk/locomotor",
        "@iwsdk/core:missing_required_transitive_@iwsdk/xr-input",
        "@iwsdk/core:missing_required_transitive_@pmndrs/handle",
        "@iwsdk/core:missing_required_transitive_@pmndrs/pointer-events",
        "@iwsdk/core:missing_required_transitive_@pmndrs/uikit",
        "@iwsdk/core:missing_required_transitive_@pmndrs/uikitml",
        "@iwsdk/core:missing_required_transitive_@preact/signals-core",
        "@iwsdk/core:missing_required_transitive_elics",
        "@iwsdk/core:missing_required_transitive_three-mesh-bvh",
        "@iwsdk/core:missing_transitive_license_three",
      ],
      reviewWarnings: [],
    });
  });

  it("blocks IWSDK package selections outside the allowed unattended first slice", () => {
    expect(evaluateIwsdkPreInstallPackageSelection([
      { name: "@iwsdk/spatial-ui", version: "0.3.1", license: "MIT", transitivePackages: [] },
      { name: "@iwsdk/locomotor", version: "0.3.1", license: "MIT", transitivePackages: [] },
      { name: "@iwsdk/vite-plugin-uikitml", version: "0.3.1", license: "MIT", transitivePackages: [] },
    ])).toEqual({
      readyToInstallInSidecar: false,
      blockers: [
        "@iwsdk/spatial-ui:not_allowed_in_first_slice",
        "@iwsdk/locomotor:not_allowed_in_first_slice",
        "@iwsdk/vite-plugin-uikitml:not_allowed_in_first_slice",
      ],
      reviewWarnings: [
        "@iwsdk/locomotor:review_required_package",
        "@iwsdk/vite-plugin-uikitml:review_required_package",
      ],
    });
  });

  it("blocks sharp-libvips transitive variants and normalizes copyleft license matching", () => {
    expect(evaluateIwsdkPreInstallPackageSelection([
      {
        name: "@iwsdk/core",
        version: "0.3.1",
        license: "lgpl-3.0-or-later",
        transitivePackages: ["@img/sharp-libvips-linux-x64"],
      },
      {
        name: "@iwsdk/xr-input",
        version: "0.3.1",
        license: "Apache-2.0 OR gpl-3.0-only",
        transitivePackages: [],
      },
    ])).toEqual({
      readyToInstallInSidecar: false,
      blockers: [
        "@iwsdk/core:blocked_license_LGPL",
        "@iwsdk/core:blocked_transitive_@img/sharp-libvips-linux-x64",
        "@iwsdk/xr-input:blocked_license_GPL",
      ],
      reviewWarnings: [],
    });
  });

  it("blocks unpinned, blocked, and license-sensitive IWSDK package selections before installation", () => {
    expect(evaluateIwsdkPreInstallPackageSelection([
      { name: "@iwsdk/core", version: "^0.3.1", license: "MIT", transitivePackages: [] },
      { name: "@iwsdk/reference", version: "0.3.2", license: "MIT", transitivePackages: ["@huggingface/transformers"] },
      { name: "@meta-quest/hzdb", version: "1.1.0", license: "UNLICENSED", transitivePackages: [] },
      {
        name: "@iwsdk/vite-plugin-gltf-optimizer",
        version: "0.3.1",
        license: "MIT",
        transitivePackages: ["@img/sharp-libvips-darwin-arm64"],
      },
    ])).toEqual({
      readyToInstallInSidecar: false,
      blockers: [
        "@iwsdk/core:version_not_exact",
        "@iwsdk/reference:blocked_package",
        "@meta-quest/hzdb:blocked_package",
        "@meta-quest/hzdb:blocked_license_UNLICENSED",
        "@iwsdk/vite-plugin-gltf-optimizer:not_allowed_in_first_slice",
        "@iwsdk/vite-plugin-gltf-optimizer:blocked_transitive_@img/sharp-libvips-darwin-arm64",
      ],
      reviewWarnings: [
        "@iwsdk/vite-plugin-gltf-optimizer:review_required_package",
      ],
    });
  });

  it("treats the current no-sidecar workspace as contract-only and posture-ready", () => {
    expect(evaluateIwsdkWorkspacePosture({
      sidecarAppExists: false,
      sidecarInstallApproved: false,
      dependencies: [],
      sourceReferences: [],
      scriptReferences: [],
      lockfilePackageNames: [],
      packageManagerControls: {
        workspacePostureInVerify: true,
        auditScriptPresent: true,
        licenseScriptPresent: true,
      },
    })).toEqual({
      ready: true,
      sidecarStatus: "absent_contract_only",
      blockers: [],
      reviewWarnings: [],
    });
  });

  it("blocks IWSDK dependencies or imports outside the sidecar roots", () => {
    expect(evaluateIwsdkWorkspacePosture({
      sidecarAppExists: false,
      sidecarInstallApproved: false,
      dependencies: [
        {
          manifestPath: "apps/ui-xr/package.json",
          field: "dependencies",
          name: "@iwsdk/core",
          version: "0.3.1",
        },
      ],
      sourceReferences: [
        {
          filePath: "apps/ui-xr/src/runtime.tsx",
          packageName: "@iwsdk/xr-input",
        },
      ],
      scriptReferences: [],
      lockfilePackageNames: [],
      packageManagerControls: {
        workspacePostureInVerify: true,
        auditScriptPresent: true,
        licenseScriptPresent: true,
      },
    })).toEqual({
      ready: false,
      sidecarStatus: "absent_contract_only",
      blockers: [
        "dependency_outside_iwsdk_sidecar:apps/ui-xr/package.json:dependencies.@iwsdk/core",
        "source_import_outside_iwsdk_sidecar:apps/ui-xr/src/runtime.tsx:@iwsdk/xr-input",
      ],
      reviewWarnings: [],
    });
  });

  it("blocks IWSDK installs and imports in the advisory policy package", () => {
    expect(evaluateIwsdkWorkspacePosture({
      sidecarAppExists: false,
      sidecarInstallApproved: false,
      dependencies: [
        {
          manifestPath: "packages/openclinxr/arena/iwsdk-spike/package.json",
          field: "devDependencies",
          name: "@iwsdk/core",
          version: "0.3.1",
        },
      ],
      sourceReferences: [
        {
          filePath: "packages/openclinxr/arena/iwsdk-spike/src/accidental.ts",
          packageName: "@iwsdk/xr-input",
        },
      ],
      scriptReferences: [
        {
          manifestPath: "package.json",
          scriptName: "iwsdk:create",
          command: "pnpm create @iwsdk@0.3.1",
        },
      ],
      lockfilePackageNames: [],
      packageManagerControls: {
        workspacePostureInVerify: true,
        auditScriptPresent: true,
        licenseScriptPresent: true,
      },
    })).toEqual({
      ready: false,
      sidecarStatus: "absent_contract_only",
      blockers: [
        "dependency_outside_iwsdk_sidecar:packages/openclinxr/arena/iwsdk-spike/package.json:devDependencies.@iwsdk/core",
        "source_import_outside_iwsdk_sidecar:packages/openclinxr/arena/iwsdk-spike/src/accidental.ts:@iwsdk/xr-input",
        "blocked_script_action:package.json:scripts.iwsdk:create:iwsdk_create",
      ],
      reviewWarnings: [],
    });
  });

  it("requires operator approval and root package-manager controls when the sidecar exists", () => {
    expect(evaluateIwsdkWorkspacePosture({
      sidecarAppExists: true,
      sidecarInstallApproved: false,
      dependencies: [
        {
          manifestPath: "apps/arena/ui-xr-iwsdk-spike/package.json",
          field: "dependencies",
          name: "@iwsdk/core",
          version: "0.3.1",
        },
      ],
      sourceReferences: [],
      scriptReferences: [],
      lockfilePackageNames: [],
      packageManagerControls: {
        workspacePostureInVerify: true,
        auditScriptPresent: true,
        licenseScriptPresent: true,
      },
    })).toEqual({
      ready: false,
      sidecarStatus: "present_unapproved",
      blockers: ["sidecar_app_present_without_operator_approval"],
      reviewWarnings: [],
    });

    expect(evaluateIwsdkWorkspacePosture({
      sidecarAppExists: true,
      sidecarInstallApproved: true,
      sidecarLockfileImporterPresent: true,
      sidecarLockfilePackageNames: ["@iwsdk/core", "@iwsdk/xr-input"],
      dependencies: [
        {
          manifestPath: "apps/arena/ui-xr-iwsdk-spike/package.json",
          field: "dependencies",
          name: "@iwsdk/core",
          version: "0.3.1",
        },
        {
          manifestPath: "apps/arena/ui-xr-iwsdk-spike/package.json",
          field: "dependencies",
          name: "@iwsdk/xr-input",
          version: "0.3.1",
        },
      ],
      sourceReferences: [],
      scriptReferences: [],
      lockfilePackageNames: [],
      packageManagerControls: {
        workspacePostureInVerify: true,
        threeOverrideExact: true,
        auditScriptPresent: true,
        licenseScriptPresent: true,
      },
    })).toEqual({
      ready: true,
      sidecarStatus: "present_approved",
      blockers: [],
      reviewWarnings: [],
    });
  });

  it("blocks unpinned, review-only, and blocked IWSDK workspace package posture", () => {
    expect(evaluateIwsdkWorkspacePosture({
      sidecarAppExists: true,
      sidecarInstallApproved: true,
      sidecarLockfileImporterPresent: true,
      dependencies: [
        {
          manifestPath: "apps/arena/ui-xr-iwsdk-spike/package.json",
          field: "dependencies",
          name: "@iwsdk/core",
          version: "^0.3.1",
        },
        {
          manifestPath: "apps/arena/ui-xr-iwsdk-spike/package.json",
          field: "devDependencies",
          name: "@iwsdk/vite-plugin-uikitml",
          version: "0.3.1",
        },
        {
          manifestPath: "apps/arena/ui-xr-iwsdk-spike/package.json",
          field: "devDependencies",
          name: "@iwsdk/reference",
          version: "0.3.1",
        },
      ],
      sourceReferences: [],
      scriptReferences: [
        {
          manifestPath: "package.json",
          scriptName: "iwsdk:reference:warmup",
          command: "pnpm dlx @iwsdk/reference@0.3.2 iwsdk-reference warmup",
        },
        {
          manifestPath: "apps/ui-xr/package.json",
          scriptName: "iwsdk:create",
          command: "pnpm dlx @iwsdk/create@0.3.1",
        },
      ],
      lockfilePackageNames: ["@meta-quest/hzdb", "@img/sharp-libvips-linux-x64"],
      packageManagerControls: {
        workspacePostureInVerify: false,
        auditScriptPresent: false,
        licenseScriptPresent: false,
      },
    })).toEqual({
      ready: false,
      sidecarStatus: "present_approved",
      blockers: [
        "blocked_script_action:package.json:scripts.iwsdk:reference:warmup:iwsdk_reference_warmup",
        "blocked_script_action:apps/ui-xr/package.json:scripts.iwsdk:create:iwsdk_create",
        "uikitml_spatial_text_package_present_without_operator_approval:apps/arena/ui-xr-iwsdk-spike/package.json:devDependencies.@iwsdk/vite-plugin-uikitml",
        "@iwsdk/core:version_not_exact",
        "@iwsdk/vite-plugin-uikitml:not_allowed_in_first_slice",
        "@iwsdk/reference:blocked_package",
        "blocked_package_in_lockfile:@meta-quest/hzdb",
        "blocked_transitive_package_in_lockfile:@img/sharp-libvips-linux-x64",
        "missing_package_manager_control_pin_three_override",
        "missing_package_manager_control_record_pnpm_audit",
        "missing_package_manager_control_record_license_policy_report",
        "iwsdk_workspace_posture_not_in_verify",
      ],
      reviewWarnings: [
        "@iwsdk/vite-plugin-uikitml:review_required_package",
      ],
    });
  });

  it("accepts metrics exactly at the spike thresholds", () => {
    expect(evaluateIwsdkSpikeMetrics({
      installedNodeModulesMb: 300,
      injectedDevRuntimeKb: 1200,
      appJsBundleKb: 550,
      bundleDeltaVsUiXrKb: 100,
      baselineAppBundleSource: "apps/ui-xr/dist/assets/index-BIObl4Qc.js",
      smokePlanHash: "runtime-state:iwsdk-station-mcp-smoke-plan:v1",
      canvasNonblank: true,
      requiredSceneObjectNames: ["bed"],
      observedSceneObjectNames: ["bed"],
      controllerSelectTraceTag: "ecg_request",
      observedTraceActionTags: ["ecg_request"],
      consoleErrorCount: 0,
      foregroundQuestPreflightReady: true,
      avgFps: 72,
      p95FrameMs: 25,
      controllerSelectLatencyMs: 150,
    })).toEqual({
      readyForCommittedSpike: true,
      readyForProductionRuntime: true,
      blockers: [],
    });
  });

  it("defines the UI-XR station parity contract that sidecar metrics must cite", () => {
    expect(buildIwsdkUiXrStationParityContract()).toEqual({
      source: "packages/openclinxr/xr-runtime-state/src/runtime-state.ts",
      baselineAppBundleSource: "apps/ui-xr/dist/assets/index-*.js",
      smokePlanHash: "runtime-state:iwsdk-station-mcp-smoke-plan:v1",
      mcpToolOrder: [
        "xr_get_session_status",
        "xr_accept_session",
        "browser_screenshot",
        "scene_get_hierarchy",
        "xr_select",
        "browser_get_console_logs",
      ],
      requiredSceneObjectNames: [
        "openclinxr.ed-chest-pain.station-root",
        "openclinxr.ed-chest-pain.ambient-light",
        "openclinxr.ed-chest-pain.key-light",
        "openclinxr.ed-chest-pain.floor",
        "openclinxr.ed-chest-pain.environment-shell",
        "openclinxr.ed-chest-pain.environment-shell.generated-glb",
        "openclinxr.ed-chest-pain.bed",
        "openclinxr.ed-chest-pain.monitor",
        "openclinxr.ed-chest-pain.ecg-cart-12-lead",
        "openclinxr.ed-chest-pain.ecg-cart-12-lead.generated-glb",
        "openclinxr.ed-chest-pain.iv-pole-with-pump",
        "openclinxr.ed-chest-pain.iv-pole-with-pump.generated-glb",
        "openclinxr.ed-chest-pain.patient-robert-hayes",
        "openclinxr.ed-chest-pain.patient-robert-hayes.generated-humanoid-glb",
        "openclinxr.ed-chest-pain.nurse-maria-alvarez",
        "openclinxr.ed-chest-pain.nurse-maria-alvarez.generated-humanoid-glb",
        "openclinxr.ed-chest-pain.spouse-anna-hayes",
        "openclinxr.ed-chest-pain.spouse-anna-hayes.generated-humanoid-glb",
        "openclinxr.ed-chest-pain.wall-clock",
        "openclinxr.ed-chest-pain.in-vr-clinical-panel",
        "openclinxr.ed-chest-pain.in-vr-dialogue-panel",
        "openclinxr.ed-chest-pain.in-vr-actor-realism-requirements-panel",
        "openclinxr.ed-chest-pain.in-vr-input-panel",
        "openclinxr.ed-chest-pain.controller-grip-left",
        "openclinxr.ed-chest-pain.controller-grip-right",
      ],
      controllerSelectTraceTag: "ecg_request",
    });
  });

  it("keeps sidecar spike readiness blocked when semantic parity evidence is missing", () => {
    expect(evaluateIwsdkSpikeMetrics({
      installedNodeModulesMb: 287,
      injectedDevRuntimeKb: 1116.3,
      appJsBundleKb: 504.47,
      bundleDeltaVsUiXrKb: 24,
      consoleErrorCount: 0,
    })).toEqual({
      readyForCommittedSpike: false,
      readyForProductionRuntime: false,
      blockers: [
        "missing_baseline_app_bundle_source",
        "missing_smoke_plan_hash",
        "canvas_nonblank_not_confirmed",
        "missing_required_scene_object_names",
        "missing_observed_scene_object_names",
        "missing_controller_select_trace_tag",
        "missing_foreground_quest_preflight_ready",
        "missing_avg_fps",
        "missing_p95_frame_ms",
        "missing_controller_select_latency_ms",
      ],
    });
  });

  it("separates sidecar spike readiness from production readiness when Quest evidence is missing", () => {
    expect(evaluateIwsdkSpikeMetrics({
      installedNodeModulesMb: 287,
      injectedDevRuntimeKb: 1116.3,
      appJsBundleKb: 504.47,
      bundleDeltaVsUiXrKb: 24,
      baselineAppBundleSource: "apps/ui-xr/dist/assets/index-BIObl4Qc.js",
      smokePlanHash: "runtime-state:iwsdk-station-mcp-smoke-plan:v1",
      canvasNonblank: true,
      requiredSceneObjectNames: ["openclinxr.ed-chest-pain.bed", "openclinxr.ed-chest-pain.monitor"],
      observedSceneObjectNames: ["openclinxr.ed-chest-pain.bed", "openclinxr.ed-chest-pain.monitor"],
      controllerSelectTraceTag: "ecg_request",
      observedTraceActionTags: ["ecg_request"],
      consoleErrorCount: 0,
    })).toEqual({
      readyForCommittedSpike: true,
      readyForProductionRuntime: false,
      blockers: [
        "missing_foreground_quest_preflight_ready",
        "missing_avg_fps",
        "missing_p95_frame_ms",
        "missing_controller_select_latency_ms",
      ],
    });
  });

  it("reports concrete metric blockers when a spike exceeds budget", () => {
    expect(evaluateIwsdkSpikeMetrics({
      installedNodeModulesMb: 315,
      injectedDevRuntimeKb: 1250,
      appJsBundleKb: 610,
      bundleDeltaVsUiXrKb: 140,
      avgFps: 65,
      p95FrameMs: 31,
      controllerSelectLatencyMs: 220,
      consoleErrorCount: 1,
      foregroundQuestPreflightReady: false,
      baselineAppBundleSource: "apps/ui-xr/dist/assets/index-BIObl4Qc.js",
      smokePlanHash: "runtime-state:iwsdk-station-mcp-smoke-plan:v1",
      canvasNonblank: true,
      requiredSceneObjectNames: ["bed", "monitor"],
      observedSceneObjectNames: ["bed"],
      controllerSelectTraceTag: "ecg_request",
      observedTraceActionTags: ["urgent_escalation"],
    })).toEqual({
      readyForCommittedSpike: false,
      readyForProductionRuntime: false,
      blockers: [
        "installed_node_modules_mb_over_budget",
        "injected_dev_runtime_kb_over_budget",
        "app_js_bundle_kb_over_budget",
        "bundle_delta_vs_ui_xr_kb_over_budget",
        "console_errors_present",
        "missing_scene_object:monitor",
        "controller_select_trace_tag_not_observed:ecg_request",
        "foreground_quest_preflight_not_ready",
        "avg_fps_below_floor",
        "p95_frame_ms_over_budget",
        "controller_select_latency_ms_over_budget",
      ],
    });
  });
});
