import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "../checks/entrypoint-imports-resolve.js";
import {
  duplicateExportedNames,
  exportSurfaceViolations,
  findDuplicateExportedNames,
  formatDuplicateExportedNames,
  packageExportSurface,
} from "../checks/package-export-surface.js";

/**
 * No workspace package may publish more exported names than its ceiling, and every
 * workspace package must have a ceiling. See `package-export-surface.ts` for what is
 * counted and why.
 *
 * MEASURED 2026-12-17/18 (surface S3). Before the unused-export removal the same checker
 * count was 2,000 across these 76 packages (1,988 across the 68 `packages/` roots the
 * surface script enumerated, plus 12 in the two apps with an `exports` map); about 420
 * distinct package names had no importer outside their own package. 321 counted names
 * were removed (315 distinct; 13 root definitions in `@openclinxr/asset-registry`,
 * `@openclinxr/ui-route-admin` and `@openclinxr/xr-sync-client` stayed published because
 * their own tests import them from the defining entry file), leaving 1,679. The ceilings
 * below are those measured counts: raising one is the deliberate act this test exists to
 * force, and lowering one when a removal lands keeps the ratchet tight.
 * `@openclinxr/xr-scene` keeps today's count (44) untouched: that package belongs to
 * another lane (FORBID in the S3 brief), so no name was removed from it here.
 * Hair landing (2026-12-18) raised xr-scene 44 → 45 for `caseHairPigmentForActor` on
 * `./strand-hair`, imported by `@openclinxr/xr-asset-loading` (generated-loaders.ts) to pass
 * the case's hair pigment to the strand loader.
 * S1 hair station (2026-12-19) raised factory-stations 42 → 44 for `planHairGenerate` +
 * `runHairGenerate`, imported by `tools/openclinxr/asset-pipeline/hair/hair-station-cli.ts`
 * (outside the package) as the one-command hair_generate CLI.
 * Surface S4 (2026-12-18) then split rest's scenario-promotion harness (12 names, 756 src
 * lines) into the new `@openclinxr/rest-promotion-harness` side-car: rest 99 → 87, harness
 * ceiling 12. Surface S6 (2026-12-18) split xr-humanoid-animation's evidence writers
 * (3 names) into `@openclinxr/xr-humanoid-animation-evidence` (ceiling 4) and lowered
 * xr-humanoid-animation 40 → 38 (the `HumanoidAnimationObserver` port type replaces them).
 * Surface S8 (2026-12-18) then removed every name published by more than one entry
 * (61 checker-measured duplicates; the one-entry-per-name test below was RED on that
 * tree listing all 61). Ceilings lowered by exactly the removed duplicate
 * publications: config-vitest 9 → 4, domain 26 → 25, factory-station-core 43 → 39,
 * factory-stations 45 → 42, png-measure 3 → 2, rest 87 → 83, scenario-fixtures
 * 38 → 30, ui-route-shared 12 → 11, ui-shared 45 → 42, xr-dialogue 110 → 76,
 * xr-pose 31 → 30, xr-sync-client 23 → 19.
 *
 * PROBED 2026-12-18. Appended `export const s3ProbeDummyExport = 1;` to
 * `packages/openclinxr/telemetry/src/index.ts`: this test failed with
 * `@openclinxr/telemetry: 12 exported name(s) exceeds its ceiling of 11`. Reverted
 * (file restored byte-for-byte): green again, 3/3.
 *
 * PROBED 2026-12-18 (S8). Re-added `export { decodePng } from "./decode-png.js";` to
 * `packages/openclinxr/png-measure/src/evidence-png.ts` (a second entry): the
 * one-entry-per-name test failed listing
 * `@openclinxr/png-measure: "decodePng" is published by ".", "./evidence-png"`.
 * Reverted: green again, 5/5.
 *
 * NOT TESTED: whether a published name has a consumer (the ceiling only refuses growth;
 * S3's removal pass is what tied the counts to actual external use), names reached only
 * through inference, and runtime string references to export names.
 */

/** Measured 2026-12-18 after surface S3 (see header). SHRINK ONLY. */
const CEILINGS: Readonly<Record<string, number>> = {
  "@cellix/config-typescript": 0,
  "@cellix/config-vitest": 4,
  "@cellix/provider-contracts": 11,
  "@cellix/server-mongodb-memory-mock": 3,
  "@cellix/trace-ledger": 1,
  "@openclinxr/agent-loop": 29,
  "@openclinxr/api": 7,
  "@openclinxr/api-python-backend": 0,
  "@openclinxr/architecture-rules": 0,
  "@openclinxr/asset-registry": 160,
  "@openclinxr/auth": 9,
  "@openclinxr/capability-gateway": 40,
  "@openclinxr/compute-services-spec": 3,
  "@openclinxr/compute-slots": 3,
  "@openclinxr/config-rolldown": 2,
  "@openclinxr/conversation-policy": 27,
  "@openclinxr/data-mongodb": 4,
  "@openclinxr/data-sources-mongoose-models": 3,
  "@openclinxr/domain": 25,
  "@openclinxr/exam-assembly": 34,
  // 39 -> 40 on 2026-12-19 (F1): RecipeParamPickView published from
  // ./recipe-graph, consumed outside the package by the recipe tools
  // (tools/openclinxr/recipe-graph/types.ts) for saved-case pick metadata.
  "@openclinxr/factory-station-core": 40,
  // 44 -> 45 on 2026-12-24 (S1d): HAIR_LABELS published from the root,
  // consumed outside the package by the recipe graph's strand-hair step
  // (tools/openclinxr/recipe-graph/steps/strand-hair.ts colour choice labels).
  // 45 -> 58 on 2026-12-25 (G1): the hair menu moved to the ./hair-menu
  // entry (HAIR_LABELS leaves the root; the menu's other names publish
  // there instead), consumed outside the package by ui-route-admin's
  // case form + recipe checklist and the recipe graph's compile/strand
  // steps — pure data the browser can read without the station runners.
  // 58 -> 64 on 2026-12-26 (LAY1): the pure room-layout planner publishes
  // from ./room-layout (planRoomLayout, checkRoomLayoutPlan,
  // deriveWorkingSpaces + three types), consumed outside the package by
  // the recipe graph's compile + CLI (tools/openclinxr/recipe-graph) and
  // ui-route-admin's floor-plan panel — pure functions the browser and
  // the server must agree on, like the hair menu.
  // 64 -> 67 on 2026-12-26 (LAY2): the plan<->GLB/runtime mapping publishes
  // from ./room-layout as ONE namespace name (roomLayoutCoordinates) plus
  // measureRoomGlbFrame + the RoomGlbFrame type, consumed outside the
  // package by @openclinxr/rest's built-bundle serving (planned placements
  // in runtime coordinates) — the server and the runtime must agree on
  // the same mapping, like the hair menu.
  "@openclinxr/factory-stations": 67,
  // 38 -> 41 on 2026-12-19 (U5): FacultyScenarioCaseDocument + Query/Variables
  // published from ./client, consumed outside the package by
  // @openclinxr/ui-route-shared's admin client (getFacultyScenarioCase).
  "@openclinxr/graphql": 41,
  "@openclinxr/iwsdk-spike": 50,
  "@openclinxr/mock-realtime-voice-server": 5,
  "@openclinxr/model-gateway": 11,
  "@openclinxr/model-vetting": 32,
  "@openclinxr/model-vetting-studio": 0,
  "@openclinxr/motion-compiler": 9,
  "@openclinxr/multi-actor-state-spike": 10,
  "@openclinxr/physics-touch-artifacts": 1,
  "@openclinxr/physics-touch-contract": 14,
  "@openclinxr/png-measure": 2,
  // 83 (held): F4's registerBuiltBundleRoutes root export (84) was folded
  // into registerAuthoringRoutes on 2026-12-25 (P1), so the composition
  // root gains no new name for built-bundle play.
  "@openclinxr/rest": 83,
  "@openclinxr/rest-promotion-harness": 12,
  "@openclinxr/review-workflow": 38,
  // 30 -> 34 on 2026-12-19 (U6): approvedClinicalInitialVitalsText +
  // clinicalInitialVitalsText and their two input types published from
  // ./scenario-bank, consumed outside the package by @openclinxr/xr-station's
  // chart vitals resolver, the factory bundle producer (one shared
  // approved-vitals format) and @openclinxr/ui-route-admin's author/review
  // vitals display.
  "@openclinxr/scenario-fixtures": 34,
  "@openclinxr/scenario-runtime": 22,
  "@openclinxr/service-local-compute": 1,
  "@openclinxr/session-state": 34,
  // 41 -> 45 on 2026-12-19 (F1): FactoryRecipe + FactoryRecipePick types and
  // caseNeedsNewDraftVersion + forkScenarioAsNextDraft published from ".",
  // consumed outside the package by @openclinxr/ui-route-admin's new-case
  // model (the shared draft-fork rule) and the recipe tools' saved-case
  // writes (tools/openclinxr/recipe-graph).
  // 45 -> 46 on 2026-12-24 (F2c-4): caseFieldForFactoryRecipePick published
  // from ".", consumed outside the package by the recipe tools
  // (tools/openclinxr/recipe-graph/factory-recipe.ts) so setting a case
  // field removes picks via the same table validateScenario refuses by.
  // 46 -> 52 on 2026-12-27 (CH1): child-safety published from ".",
  // consumed outside the package by @openclinxr/rest (save warnings,
  // approval blocks, play-time sensitive/movement gates),
  // @openclinxr/ui-route-admin (case page problem list) and the recipe
  // tools (build/draft blocks, draft garment filter) — the one check both
  // the API and the recipe tool import, per the card.
  "@openclinxr/shared-schemas": 52,
  "@openclinxr/station-face-realism": 3,
  "@openclinxr/station-humanoid-lod": 4,
  "@openclinxr/station-mouth-executor": 4,
  "@openclinxr/station-mouth-objective": 10,
  "@openclinxr/station-mouth-registry": 4,
  "@openclinxr/station-mouth-solver-closedform": 1,
  "@openclinxr/station-mouth-verifier": 9,
  "@openclinxr/station-render-parity": 2,
  "@openclinxr/telemetry": 11,
  "@openclinxr/test-harness": 0,
  "@openclinxr/ui-admin": 0,
  // 32 -> 33 on 2026-12-19 (U2): NewCaseFlow published from ./new-case-flow, consumed
  // outside the package by apps/ui-admin/src/app.tsx (/authoring/new route).
  // 33 -> 34 on 2026-12-19 (U9b): assessPatientAppearance published from
  // ./new-case-flow, consumed outside the package by the ui-admin cross-check
  // against the factory's real planBodyParam.
  // 34 -> 35 on 2026-12-19 (F2b-1d): SeedWorldviewQueue restored on
  // ./seed-worldview-queue so Compile this encounter sends its pre-F2
  // compileNodes/facultyLocks/stationPayloads again; consumed outside the
  // package by apps/ui-admin (consumes.json + worldview queue tests).
  "@openclinxr/ui-route-admin": 35,
  "@openclinxr/ui-route-shared": 11,
  "@openclinxr/ui-shared": 42,
  "@openclinxr/ui-xr": 0,
  "@openclinxr/ui-xr-iwsdk-spike": 0,
  "@openclinxr/voice-gateway": 15,
  "@openclinxr/xr-actor-dialogue": 5,
  "@openclinxr/xr-asset-loading": 26,
  "@openclinxr/xr-capacity": 14,
  "@openclinxr/xr-capture-evidence": 29,
  // 76 -> 77 on 2026-12-19 (U7): InitialDialogueScenarioInput published from
  // ./package-actor-turn, consumed outside the package by
  // @openclinxr/xr-actor-dialogue (resolved-case dialogue deps) and
  // apps/ui-xr/src/main.ts.
  "@openclinxr/xr-dialogue": 81,
  "@openclinxr/xr-exam-flow": 16,
  // 38 -> 40 on 2026-12-27 (PHY11): enqueueActorMovement +
  // setActorMovementGeneration, the checked-clip hand-over the direct
  // utterance wiring in apps/ui-xr calls into the frame loop's player.
  "@openclinxr/xr-humanoid-animation": 40,
  "@openclinxr/xr-humanoid-animation-evidence": 4,
  "@openclinxr/xr-locomotion": 25,
  // 30 -> 32 on 2026-12-26 (PHY9): applyRestingPoseFrame (used by
  // xr-humanoid-animation's loop) + applyMovementOnRestingPose (the one
  // resting-pose movement function the next card connects).
  // 32 -> 34 on 2026-12-27 (PHY11): declareOwnedChains + releaseOwnedChains,
  // the claim the loop's movement player sets at weight 1 while a clip plays.
  "@openclinxr/xr-pose": 34,
  // 118 -> 119 on 2026-12-25 (P2): formatConversationTurnStatePanelLines
  // published from the root, consumed outside the package by
  // apps/ui-xr/src/main.ts (moved out of the app for its line budget).
  "@openclinxr/xr-runtime-state": 119,
  "@openclinxr/xr-runtime-wiring": 12,
  // 45 -> 58 on 2026-12-19 (U7): explicit-learner-case published from the
  // root (createExplicitLearnerCaseContext, resolveExplicitLearnerCase,
  // validateExplicitCaseBody, explicitScenarioIdFromSearch,
  // selectedScenarioIdFromLocation, selectedStationIdFromLocation,
  // learnerRuntimeAssetBundleIdFromLocation, applyStationContextToDocument,
  // the two refusal messages and three types), consumed outside the
  // package by apps/ui-xr/src/main.ts (choosing + station context moved
  // out of the app).
  // 58 -> 69 on 2026-12-25 (F4): eleven built-bundle names (eight root,
  // three on ./strand-hair). P1 2026-12-25: collapsed to the one
  // `builtBundlePlay` entry object on the root (bundle hair loading moved
  // to an internal module behind it) — 69 -> 59, i.e. c8's 58 + the one
  // entry that remains necessary.
  "@openclinxr/xr-scene": 59,
  "@openclinxr/xr-scene-cues": 38,
  // 47 -> 50 on 2026-12-26: ActorMovementSummary, createDirectActorUtteranceSubmit
  // and directUtteranceCast, consumed by apps/ui-xr/src/main.ts (typed questions).
  "@openclinxr/xr-station": 50,
  // 14 -> 15 on 2026-12-19 (U7): StationRoomResolvedScenario published from
  // the root, consumed outside the package by apps/ui-xr/src/main.ts
  // (resolved case handed to the room shell context).
  "@openclinxr/xr-station-room": 15,
  // 19 -> 20 on 2026-12-26: mountDirectLearnerUtteranceBox, consumed by
  // apps/ui-xr/src/main.ts (typed questions without the sync room).
  // 20 -> 21 on 2026-12-27 (PHY11): gazeViewOf, consumed by apps/ui-xr/src/main.ts
  // (who the learner looks at, for the typed box and the sync room alike).
  "@openclinxr/xr-sync-client": 21,
  "@openclinxr/xr-sync-server": 3,
  "@openclinxr/xr-trace-readiness": 27,
  "physics-clinical-touch": 0,
};

describe("package export surface stays within its ceiling", () => {
  it("every workspace package is at or under its ceiling, and present in the map", () => {
    const violations = exportSurfaceViolations(packageExportSurface(REPO_ROOT), CEILINGS);
    expect(
      violations,
      `A package published more exported names than its ceiling, or is missing from the map.\n` +
        `Remove the unused export (switch own-package tests to the origin module), or raise the\n` +
        `ceiling deliberately in this test with a consumer outside the package.\n  ${violations.join("\n  ")}`,
    ).toEqual([]);
  });

  it("reports a planted fixture that exceeds a ceiling", () => {
    const violations = exportSurfaceViolations(new Map([["@openclinxr/telemetry", 12]]), {
      "@openclinxr/telemetry": 11,
    });
    expect(violations).toEqual([
      "@openclinxr/telemetry: 12 exported name(s) exceeds its ceiling of 11",
    ]);
  });

  it("every workspace package publishes each name from exactly one entry (S8, 2026-12-18)", () => {
    const duplicates = duplicateExportedNames(REPO_ROOT);
    const lines = formatDuplicateExportedNames(duplicates);
    expect(
      lines,
      `A name is published by more than one entry of its package; pick the canonical entry\n` +
        `(the subpath whose module family it belongs to, else root), remove it from the others,\n` +
        `and repoint importers to the canonical entry.\n  ${lines.join("\n  ")}`,
    ).toEqual([]);
  });

  it("finds a planted name published by two entries, and honours the exemption", () => {
    const fixture = [
      {
        name: "@openclinxr/telemetry",
        entries: [
          { key: ".", names: new Set(["log", "span"]) },
          { key: "./span", names: new Set(["span"]) },
        ],
      },
      {
        name: "@openclinxr/xr-scene",
        entries: [
          { key: ".", names: new Set(["mesh"]) },
          { key: "./lod", names: new Set(["mesh"]) },
        ],
      },
    ];
    expect(formatDuplicateExportedNames(findDuplicateExportedNames(fixture))).toEqual([
      '@openclinxr/telemetry: "span" is published by ".", "./span"',
    ]);
    expect(
      findDuplicateExportedNames(fixture, new Set(["@openclinxr/telemetry", "@openclinxr/xr-scene"])),
    ).toEqual([]);
  });

  it("reports a package missing from the ceiling map", () => {
    const violations = exportSurfaceViolations(new Map([["@openclinxr/new-package", 3]]), {});
    expect(violations).toEqual([
      "@openclinxr/new-package: 3 exported name(s) but no ceiling in the map — add one deliberately",
    ]);
  });
});
