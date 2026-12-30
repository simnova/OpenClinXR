/**
 * IWSDK station smoke plan and scene-object names, extracted from
 * `@openclinxr/xr-runtime-state` (RI24): the owner's trace-action handoff
 * evidence consumes the plan builder in production, and the scene-object
 * names are the stable station contract the owner republishes. The tool
 * and step types stay internal to this module; only the plan type is
 * published.
 */

import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";

type IwsdkStationMcpSmokeTool =
  | "xr_get_session_status"
  | "xr_accept_session"
  | "browser_screenshot"
  | "scene_get_hierarchy"
  | "xr_select"
  | "browser_get_console_logs";

type IwsdkStationMcpSmokeStep = {
  id: string;
  toolName: IwsdkStationMcpSmokeTool;
  expectedEvidence: string;
  traceTag?: string;
  requiredSceneObjects?: string[];
};

export type IwsdkStationMcpSmokePlan = {
  mode: "agent";
  smokePlanHash: string;
  scenarioId: string;
  scenarioVersion: number;
  scenarioTitle: string;
  mcpToolOrder: IwsdkStationMcpSmokeTool[];
  requiredSceneObjectNames: string[];
  controllerSelectTraceTag: string;
  steps: IwsdkStationMcpSmokeStep[];
  blockedUntil: string[];
};


export const iwsdkStationSceneObjects = {
  stationRoot: "openclinxr.ed-chest-pain.station-root",
  ambientLight: "openclinxr.ed-chest-pain.ambient-light",
  keyLight: "openclinxr.ed-chest-pain.key-light",
  floor: "openclinxr.ed-chest-pain.floor",
  environmentShell: "openclinxr.ed-chest-pain.environment-shell",
  generatedEnvironmentShell: "openclinxr.ed-chest-pain.environment-shell.generated-glb",
  bed: "openclinxr.ed-chest-pain.bed",
  monitor: "openclinxr.ed-chest-pain.monitor",
  ecgCart: "openclinxr.ed-chest-pain.ecg-cart-12-lead",
  generatedEcgCart: "openclinxr.ed-chest-pain.ecg-cart-12-lead.generated-glb",
  ivPoleWithPump: "openclinxr.ed-chest-pain.iv-pole-with-pump",
  generatedIvPoleWithPump: "openclinxr.ed-chest-pain.iv-pole-with-pump.generated-glb",
  patientRobertHayes: "openclinxr.ed-chest-pain.patient-robert-hayes",
  patientRobertHayesGeneratedHumanoid: "openclinxr.ed-chest-pain.patient-robert-hayes.generated-humanoid-glb",
  nurseMariaAlvarez: "openclinxr.ed-chest-pain.nurse-maria-alvarez",
  nurseMariaAlvarezGeneratedHumanoid: "openclinxr.ed-chest-pain.nurse-maria-alvarez.generated-humanoid-glb",
  spouseAnnaHayes: "openclinxr.ed-chest-pain.spouse-anna-hayes",
  spouseAnnaHayesGeneratedHumanoid: "openclinxr.ed-chest-pain.spouse-anna-hayes.generated-humanoid-glb",
  wallClock: "openclinxr.ed-chest-pain.wall-clock",
  clinicalPanel: "openclinxr.ed-chest-pain.in-vr-clinical-panel",
  dialoguePanel: "openclinxr.ed-chest-pain.in-vr-dialogue-panel",
  actorRealismPanel: "openclinxr.ed-chest-pain.in-vr-actor-realism-requirements-panel",
  inputPanel: "openclinxr.ed-chest-pain.in-vr-input-panel",
  controllerGripLeft: "openclinxr.ed-chest-pain.controller-grip-left",
  controllerGripRight: "openclinxr.ed-chest-pain.controller-grip-right",
} as const;

export const iwsdkStationSceneObjectNames = Object.values(iwsdkStationSceneObjects);

const iwsdkStationMcpSmokePlanHash = "runtime-state:iwsdk-station-mcp-smoke-plan:v1";

const iwsdkStationMcpSmokeToolOrder: IwsdkStationMcpSmokeTool[] = [
  "xr_get_session_status",
  "xr_accept_session",
  "browser_screenshot",
  "scene_get_hierarchy",
  "xr_select",
  "browser_get_console_logs",
];


export function buildIwsdkStationMcpSmokePlan(
  state: { scenarioId: string; title: string; requiredTraceTags: readonly string[] } = {
    scenarioId: edChestPainScenario.scenarioId,
    title: edChestPainScenario.title,
    requiredTraceTags: [...edChestPainScenario.requiredTraceTags],
  },
): IwsdkStationMcpSmokePlan {
  const controllerSelectTraceTag = state.requiredTraceTags.includes("ecg_request")
    ? "ecg_request"
    : state.requiredTraceTags[0] ?? "";

  return {
    mode: "agent",
    smokePlanHash: iwsdkStationMcpSmokePlanHash,
    scenarioId: state.scenarioId,
    scenarioVersion: edChestPainScenario.version,
    scenarioTitle: state.title,
    mcpToolOrder: [...iwsdkStationMcpSmokeToolOrder],
    requiredSceneObjectNames: [...iwsdkStationSceneObjectNames],
    controllerSelectTraceTag,
    steps: [
      {
        id: "session-status",
        toolName: "xr_get_session_status",
        expectedEvidence: "XR session support state is recorded before accepting or emulating input.",
      },
      {
        id: "accept-session",
        toolName: "xr_accept_session",
        expectedEvidence: "Immersive session enters a ready state without warning or error console output.",
      },
      {
        id: "nonblank-screenshot",
        toolName: "browser_screenshot",
        expectedEvidence: "The ED bay canvas is nonblank and the EHR/control panel remains readable at the bounded agent screenshot size.",
      },
      {
        id: "scene-hierarchy",
        toolName: "scene_get_hierarchy",
        expectedEvidence: "Named station objects are present so agent reviewers can verify clinical actors and equipment without screenshot-only inference.",
        requiredSceneObjects: [...iwsdkStationSceneObjectNames],
      },
      {
        id: "controller-select-trace",
        toolName: "xr_select",
        expectedEvidence: "A controller select records the same learner trace action as the desktop trace button.",
        traceTag: controllerSelectTraceTag,
      },
      {
        id: "console-clean",
        toolName: "browser_get_console_logs",
        expectedEvidence: "No warning or error console messages are present after the trace interaction.",
      },
    ],
    blockedUntil: [
      "apps_ui_xr_iwsdk_sidecar_exists_with_exact_iwsdk_versions",
      "iwsdk_agent_tooling_evidence_records_32_tool_inventory",
      "physical_quest3_foreground_frame_pacing_still_required_for_production",
    ],
  };
}

