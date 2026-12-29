import { existsSync, mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  AssetGenerationCapabilityFacade,
  buildEncounterWorkerMaterializationPlan,
  createEncounterAssetGenerationQueueMessage,
  type EncounterExecutableAssetGenerationRequest,
} from "@openclinxr/capability-gateway";

function sandbox(): string {
  const root = mkdtempSync(join(tmpdir(), "openclinxr-scan1-"));
  const workdir = join(root, "sandbox");
  mkdirSync(workdir);
  return workdir;
}

function filesUnder(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(full));
    else found.push(full);
  }
  return found;
}

function encounterRequest(overrides: Partial<EncounterExecutableAssetGenerationRequest>): EncounterExecutableAssetGenerationRequest {
  return {
    requestId: "encounter_assets_scan1_001",
    tenantId: "tenant_alpha",
    examRunId: "exam_run_1",
    encounterId: "encounter_1",
    scenarioId: "ed_chest_pain_priority_v1",
    stationId: "ed_chest_pain_station_v1",
    encounterDefinitionRef: { storeKind: "mongoose", documentId: "scenario_ed_chest_pain_v1" },
    targetAssetStore: { storeKind: "azurite_blob", containerName: "openclinxr-assets", blobPrefix: "scenario-assets/ed/" },
    persistenceTarget: { storeKind: "mongoose", collectionName: "encounter_asset_generation_jobs" },
    requestedStages: ["scene-manifest-freeze", "runtime-bundle-publication", "review-evidence-gate"],
    optimizationWindow: { expectedMinimumHours: 2, expectedMaximumHours: 96, mayRunForDays: true, checkpointIntervalMinutes: 30 },
    evidenceGates: {
      requireGeneratedSceneManifest: true,
      requireRuntimeBundlePublication: true,
      requireHumanReviewBeforeLearnerUse: true,
      requireQuestEvidenceBeforeQuestReadinessClaim: true,
    },
    policy: { allowPaidCloudApis: false, allowProductionDeployment: false, productionReadinessClaimed: false },
    ...overrides,
  };
}

describe("asset generation path safety", () => {
  it.each([
    "../../outside-escape",
    "..%5coutside-escape",
    "%2e%2e%2foutside-escape",
    "/absolute/outside-escape",
    "nested/outside-escape",
    "bad\u0000name",
  ])("refuses a traversal clipId (%j) and writes nothing outside the sandbox", async (clipId) => {
    const workdir = sandbox();
    const facade = new AssetGenerationCapabilityFacade({ now: () => "2026-12-29T00:00:00.000Z" });
    const record = await facade.submit({
      profile: "local-development",
      capabilityId: "animation-generation",
      payload: { clipId },
      policy: { sandboxWorkdir: workdir },
    });
    expect(record.status).toBe("failed");
    expect(record.error?.message ?? "").toMatch(/clipId|plain name|safe/i);
    expect(filesUnder(workdir)).toEqual([]);
    expect(existsSync(join(dirname(workdir), "outside-escape.glb"))).toBe(false);
    expect(existsSync(resolve(workdir, "outside-escape.glb"))).toBe(false);
  });

  it("refuses a traversal requestId used as the clip identity fallback", async () => {
    const workdir = sandbox();
    const facade = new AssetGenerationCapabilityFacade({ now: () => "2026-12-29T00:00:00.000Z" });
    const record = await facade.submit({
      profile: "local-development",
      capabilityId: "animation-generation",
      payload: { requestId: "../../outside-request" },
      policy: { sandboxWorkdir: workdir },
    });
    expect(record.status).toBe("failed");
    expect(filesUnder(workdir)).toEqual([]);
    expect(existsSync(join(dirname(workdir), "outside-request.glb"))).toBe(false);
  });

  it("still publishes a good clipId inside the sandbox", async () => {
    const workdir = sandbox();
    const facade = new AssetGenerationCapabilityFacade({ now: () => "2026-12-29T00:00:00.000Z" });
    const record = await facade.submit({
      profile: "local-development",
      capabilityId: "animation-generation",
      payload: { clipId: "openclinxr_role_patient_guard_withdraw_rlq" },
      policy: { sandboxWorkdir: workdir },
    });
    expect(record.status).toBe("succeeded");
    const glb = record.artifacts.find((artifact) => artifact.path.endsWith(".glb"));
    expect(glb).toBeDefined();
    expect(glb?.path.startsWith(resolve(workdir))).toBe(true);
    expect(filesUnder(workdir).length).toBeGreaterThan(0);
  });

  it("refuses a traversal jobId before any deterministic artifact is written", async () => {
    const workdir = sandbox();
    const facade = new AssetGenerationCapabilityFacade({
      idFactory: () => "../../job-escape",
      now: () => "2026-12-29T00:00:00.000Z",
    });
    await expect(
      facade.submit({
        profile: "local-development",
        capabilityId: "character-generation",
        payload: {},
        policy: { sandboxWorkdir: workdir },
      }),
    ).rejects.toThrow(/job id/i);
    expect(filesUnder(workdir)).toEqual([]);
    expect(existsSync(join(dirname(workdir), "job-escape"))).toBe(false);
  });

  it("refuses an actorGlbPath outside the public asset folder and writes no sidecar", async () => {
    const workdir = sandbox();
    const facade = new AssetGenerationCapabilityFacade({ now: () => "2026-12-29T00:00:00.000Z" });
    for (const actorGlbPath of ["../../outside.glb", "/etc/passwd.glb", "%2e%2e%2foutside.glb", "bad\u0000name.glb"]) {
      const record = await facade.submit({
        profile: "local-development",
        capabilityId: "animation-generation",
        payload: {
          scenarioId: "ed_chest_pain_priority_v1",
          actorId: "patient_robert_hayes_v1",
          region: "abdomen_rlq",
          actorGlbPath,
        },
        policy: { sandboxWorkdir: workdir },
      });
      expect(record.status).toBe("failed");
      expect(filesUnder(workdir)).toEqual([]);
    }
  });

  it("refuses traversal request and scenario ids in encounter requests instead of rewriting them", () => {
    expect(() =>
      createEncounterAssetGenerationQueueMessage(encounterRequest({ requestId: "../../evil-request" })),
    ).toThrow(/requestId/);
    expect(() =>
      createEncounterAssetGenerationQueueMessage(encounterRequest({ scenarioId: "%2e%2e%2fevil-scenario" })),
    ).toThrow(/scenarioId/);
    expect(() =>
      buildEncounterWorkerMaterializationPlan({
        request: encounterRequest({ scenarioId: "..%5cevil-scenario" }),
        workOrders: [],
      }),
    ).toThrow(/scenarioId/);
  });
});
