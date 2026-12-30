import {
  buildIwsdkUiXrStationParityContract,
  evaluateIwsdkSpikeMetrics,
} from "@openclinxr/iwsdk-spike";
import { buildXrTraceActionHandoffEvidence, createInitialRuntimeState } from "@openclinxr/xr-runtime-state";
import { describe, expect, it } from "vitest";

describe("IWSDK UI-XR parity contract", () => {
  it("keeps the sidecar readiness contract aligned with the production XR smoke semantics", () => {
    // The smoke plan itself is a part of `@openclinxr/xr-runtime-state` and is
    // tested where it lives; here the owner's production handoff evidence is
    // the observable surface (hash, scene objects, controller tag), and the
    // tool order is pinned to the same literal the plan test pins it to.
    const handoff = buildXrTraceActionHandoffEvidence({
      state: createInitialRuntimeState(),
      actions: [],
      generatedAtMs: 0,
    });
    const plan = handoff.iwsdkSidecarHandoff;
    const contract = buildIwsdkUiXrStationParityContract();

    expect(plan.smokePlanHash).toBe("runtime-state:iwsdk-station-mcp-smoke-plan:v1");
    expect(contract.smokePlanHash).toBe(plan.smokePlanHash);
    expect(contract.mcpToolOrder).toEqual([
      "xr_get_session_status",
      "xr_accept_session",
      "browser_screenshot",
      "scene_get_hierarchy",
      "xr_select",
      "browser_get_console_logs",
    ]);
    expect(contract.requiredSceneObjectNames).toEqual(plan.requiredSceneObjectNames);
    expect(contract.controllerSelectTraceTag).toBe(plan.controllerSelectTraceTag);
    expect(evaluateIwsdkSpikeMetrics({
      installedNodeModulesMb: 0,
      injectedDevRuntimeKb: 0,
      appJsBundleKb: 0,
      bundleDeltaVsUiXrKb: 0,
      baselineAppBundleSource: contract.baselineAppBundleSource,
      smokePlanHash: contract.smokePlanHash,
      canvasNonblank: true,
      requiredSceneObjectNames: contract.requiredSceneObjectNames,
      observedSceneObjectNames: [...contract.requiredSceneObjectNames],
      controllerSelectTraceTag: contract.controllerSelectTraceTag,
      observedTraceActionTags: [contract.controllerSelectTraceTag],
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
});
