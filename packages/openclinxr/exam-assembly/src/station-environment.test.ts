import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { describe, expect, it } from "vitest";
import { assembleExamForm } from "@openclinxr/exam-assembly";

describe("station environment matching", () => {
  it("reports both swapped stations when aggregate environment coverage is complete", () => {
    const scenarioA = {
      ...edChestPainScenario,
      scenarioId: "synthetic_env_a_v1",
      title: "Synthetic Environment A",
      environment: {
        environmentId: "env_alpha_v1",
        name: "Synthetic Alpha",
        description: "Synthetic alpha environment",
      },
    };

    const scenarioB = {
      ...edChestPainScenario,
      scenarioId: "synthetic_env_b_v1",
      title: "Synthetic Environment B",
      environment: {
        environmentId: "env_beta_v1",
        name: "Synthetic Beta",
        description: "Synthetic beta environment",
      },
    };

    const blueprint = {
      blueprintId: "blueprint_station_env_swap_v1",
      title: "Station environment swap",
      stationSlots: [
        {
          slotId: "slot_alpha",
          order: 1,
          label: "Alpha station",
          requiredEnvironmentIds: ["env_alpha_v1"],
          requiredTraceTags: [],
        },
        {
          slotId: "slot_beta",
          order: 2,
          label: "Beta station",
          requiredEnvironmentIds: ["env_beta_v1"],
          requiredTraceTags: [],
        },
      ],
      timing: {
        doorwaySeconds: 60,
        encounterSeconds: 900,
        noteSeconds: 600,
        breakAfterStationOrders: [],
      },
      requiredTraceTags: [],
      requiredSafetyCriticalTraceTags: [],
    };

    // Swapped: scenarioB (beta env) is in slot_alpha, scenarioA (alpha env) is in slot_beta.
    const form = assembleExamForm({
      examFormId: "form_station_env_swap_v1",
      blueprint,
      scenarios: [scenarioB, scenarioA],
    });

    expect(form.coverage.requiredEnvironmentIds).toEqual(["env_alpha_v1", "env_beta_v1"]);
    expect([...form.coverage.coveredEnvironmentIds].sort()).toEqual(["env_alpha_v1", "env_beta_v1"]);
    expect(form.coverage.missingEnvironmentIds).toEqual([]);
    expect(form.assemblyIssues).toEqual(
      expect.arrayContaining([
        "station_environment_mismatch:slot_alpha:synthetic_env_b_v1:env_beta_v1",
        "station_environment_mismatch:slot_beta:synthetic_env_a_v1:env_alpha_v1",
      ]),
    );
    expect(form.assemblyIssues.filter((issue) => issue.startsWith("station_environment_mismatch:"))).toHaveLength(2);
    expect(form.status).toBe("blueprint_incomplete");
  });

  it("passes when scenarios match their slots and unrestricted slots are allowed", () => {
    const scenarioA = {
      ...edChestPainScenario,
      scenarioId: "synthetic_env_a_v1",
      title: "Synthetic Environment A",
      environment: {
        environmentId: "env_alpha_v1",
        name: "Synthetic Alpha",
        description: "Synthetic alpha environment",
      },
    };

    const scenarioB = {
      ...edChestPainScenario,
      scenarioId: "synthetic_env_b_v1",
      title: "Synthetic Environment B",
      environment: {
        environmentId: "env_beta_v1",
        name: "Synthetic Beta",
        description: "Synthetic beta environment",
      },
    };

    const unrestrictedScenario = {
      ...edChestPainScenario,
      scenarioId: "synthetic_env_unrestricted_v1",
      title: "Synthetic Unrestricted",
      environment: {
        environmentId: "env_any_v1",
        name: "Synthetic Any",
        description: "Synthetic unrestricted environment",
      },
    };

    const blueprint = {
      blueprintId: "blueprint_station_env_correct_v1",
      title: "Station environment correct ordering",
      stationSlots: [
        {
          slotId: "slot_alpha",
          order: 1,
          label: "Alpha station",
          requiredEnvironmentIds: ["env_alpha_v1"],
          requiredTraceTags: [],
        },
        {
          slotId: "slot_beta",
          order: 2,
          label: "Beta station",
          requiredEnvironmentIds: ["env_beta_v1"],
          requiredTraceTags: [],
        },
        {
          slotId: "slot_unrestricted",
          order: 3,
          label: "Unrestricted station",
          requiredEnvironmentIds: [],
          requiredTraceTags: [],
        },
      ],
      timing: {
        doorwaySeconds: 60,
        encounterSeconds: 900,
        noteSeconds: 600,
        breakAfterStationOrders: [],
      },
      requiredTraceTags: [],
      requiredSafetyCriticalTraceTags: [],
    };

    const form = assembleExamForm({
      examFormId: "form_station_env_correct_v1",
      blueprint,
      scenarios: [scenarioA, scenarioB, unrestrictedScenario],
    });

    expect(form.assemblyIssues.filter((issue) => issue.startsWith("station_environment_mismatch:"))).toEqual([]);
    expect(form.coverage.missingEnvironmentIds).toEqual([]);
    expect(form.status).toBe("ready_for_review");
  });
});
