import { readFileSync } from "node:fs";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { describe, expect, it } from "vitest";
import {
  buildIwsdkStationMcpSmokePlan,
  iwsdkStationSceneObjectNames,
  iwsdkStationSceneObjects,
} from "@xr-runtime-state-lib/iwsdk-smoke-plan";

describe("IWSDK station MCP smoke plan", () => {
  it("builds an IWSDK MCP smoke plan around the current station shell without installing IWSDK", () => {
    const plan = buildIwsdkStationMcpSmokePlan();

    expect(plan).toMatchObject({
      mode: "agent",
      smokePlanHash: "runtime-state:iwsdk-station-mcp-smoke-plan:v1",
      scenarioId: edChestPainScenario.scenarioId,
      scenarioVersion: edChestPainScenario.version,
      scenarioTitle: edChestPainScenario.title,
      controllerSelectTraceTag: "ecg_request",
      mcpToolOrder: [
        "xr_get_session_status",
        "xr_accept_session",
        "browser_screenshot",
        "scene_get_hierarchy",
        "xr_select",
        "browser_get_console_logs",
      ],
      blockedUntil: [
        "apps_ui_xr_iwsdk_sidecar_exists_with_exact_iwsdk_versions",
        "iwsdk_agent_tooling_evidence_records_32_tool_inventory",
        "physical_quest3_foreground_frame_pacing_still_required_for_production",
      ],
    });
    expect(plan.steps.map((step) => step.toolName)).toEqual([
      "xr_get_session_status",
      "xr_accept_session",
      "browser_screenshot",
      "scene_get_hierarchy",
      "xr_select",
      "browser_get_console_logs",
    ]);
    expect(plan.steps.find((step) => step.id === "scene-hierarchy")?.requiredSceneObjects).toEqual(iwsdkStationSceneObjectNames);
    expect(plan.steps.find((step) => step.id === "controller-select-trace")?.traceTag).toBe("ecg_request");
    expect(plan.requiredSceneObjectNames).toEqual(iwsdkStationSceneObjectNames);
    expect(new Set(iwsdkStationSceneObjectNames).size).toBe(iwsdkStationSceneObjectNames.length);
    expect(iwsdkStationSceneObjects.patientRobertHayes).toContain("patient-robert-hayes");
  });

  it("carries the station scene-object literals the runtime stations are named by", () => {
    const source = readFileSync(new URL("./iwsdk-smoke-plan.ts", import.meta.url), "utf8");
    expect(source).toContain("generatedEcgCart: \"openclinxr.ed-chest-pain.ecg-cart-12-lead.generated-glb\"");
    expect(source).toContain("generatedIvPoleWithPump: \"openclinxr.ed-chest-pain.iv-pole-with-pump.generated-glb\"");
    expect(source).toContain("generatedEnvironmentShell: \"openclinxr.ed-chest-pain.environment-shell.generated-glb\"");
    expect(source).toContain("patientRobertHayesGeneratedHumanoid: \"openclinxr.ed-chest-pain.patient-robert-hayes.generated-humanoid-glb\"");
    expect(source).toContain("nurseMariaAlvarezGeneratedHumanoid: \"openclinxr.ed-chest-pain.nurse-maria-alvarez.generated-humanoid-glb\"");
    expect(source).toContain("spouseAnnaHayesGeneratedHumanoid: \"openclinxr.ed-chest-pain.spouse-anna-hayes.generated-humanoid-glb\"");
    expect(source).toContain("ecgCart: \"openclinxr.ed-chest-pain.ecg-cart-12-lead\"");
    expect(source).toContain("ivPoleWithPump: \"openclinxr.ed-chest-pain.iv-pole-with-pump\"");
  });

  it("picks the controller select tag from the supplied state, falling back to its first required tag", () => {
    const withoutEcg = buildIwsdkStationMcpSmokePlan({
      scenarioId: "other_scenario",
      title: "Other scenario",
      requiredTraceTags: ["first_tag", "second_tag"],
    });
    expect(withoutEcg.controllerSelectTraceTag).toBe("first_tag");
    expect(withoutEcg.scenarioId).toBe("other_scenario");
    expect(withoutEcg.scenarioTitle).toBe("Other scenario");
    expect(withoutEcg.scenarioVersion).toBe(edChestPainScenario.version);

    const noTags = buildIwsdkStationMcpSmokePlan({
      scenarioId: "empty_scenario",
      title: "Empty",
      requiredTraceTags: [],
    });
    expect(noTags.controllerSelectTraceTag).toBe("");
    expect(noTags.steps.find((step) => step.id === "controller-select-trace")?.traceTag).toBe("");
  });
});
