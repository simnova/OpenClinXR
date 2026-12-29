import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import {
  buildEncounterFactoryDryRunSummary,
  createEdChestPainLocalEncounterRuntimeAssetBundle,
  createEdChestPainLocalLearnerRuntimeAssetBundle,
  resolveScenarioActorCast,
  unstagedCastActors,
} from "@openclinxr/asset-registry/runtime-bundles";
import { describe, expect, it } from "vitest";
import { listShippedCastScenarioIds } from "@openclinxr/asset-registry";

/**
 * Brief §7 step 3, first requirement: "Verify that fixed slot assignment stages the intended
 * physician ID; if omitted, report that outcome rather than substituting another clinical actor."
 *
 * The failure this guards is silence, not omission. The local bundle has four humanoid slots
 * (patient, clinical, family, additional cast); a fifth cast actor has no slot. What it must not
 * do is drop that actor with no record, which is what it did until this landed.
 */
describe("every cast actor is staged or reported", () => {
  it("(1) every shipped cast actor is either staged in the bundle or named in the unstaged report", () => {
    for (const scenarioId of listShippedCastScenarioIds()) {
      const cast = resolveScenarioActorCast(scenarioId);
      const bundle = createEdChestPainLocalLearnerRuntimeAssetBundle({ scenarioId });
      const stagedIds = new Set(bundle.actors.map((actor) => actor.actorId));
      const reportedIds = new Set(unstagedCastActors(cast).map((row) => row.actorId));
      for (const entry of cast) {
        expect(
          stagedIds.has(entry.actorId) || reportedIds.has(entry.actorId),
          `${scenarioId}: cast actor ${entry.actorId} (${entry.role}) is neither staged nor reported`,
        ).toBe(true);
      }
    }
  });

  it("(2) the ward physician is STAGED — it used to be dropped, then reported, now staged", () => {
    // History, because the assertion inverted twice in one session and the reason matters. The
    // cast declared four actors and the bundle staged three: the clinical slot took the nurse by
    // role order and the physician disappeared with no record, so a learner met a ward nurse where
    // the case wrote a senior resident. It was first made REPORTABLE, then given the fourth slot
    // RUNTIME_SLOT_KINDS always had.
    const cast = resolveScenarioActorCast("ward_delirium_med_rec_v1");
    expect(cast.find((entry) => entry.role === "physician")?.actorId).toBe("senior_resident_ward_v1");

    const bundle = createEdChestPainLocalLearnerRuntimeAssetBundle({
      scenarioId: "ward_delirium_med_rec_v1",
    });
    expect(bundle.actors.map((actor) => actor.actorId)).toContain("senior_resident_ward_v1");
    // Staged AS a physician, not relabelled. Substituting the role would satisfy a presence check
    // while losing exactly what the brief asks to preserve.
    expect(
      bundle.actors.find((actor) => actor.actorId === "senior_resident_ward_v1")?.role,
    ).toBe("physician");
    // And the nurse keeps her own slot: the physician did not displace her.
    expect(bundle.actors.map((actor) => actor.actorId)).toContain("ward_nurse_patel_v1");
    expect(unstagedCastActors(cast)).toEqual([]);
    expect(bundle.actors.map((actor) => actor.actorId).sort()).toEqual(
      cast.map((entry) => entry.actorId).sort(),
    );
  });

  it("(3) COUNTERWEIGHT: a fully staged cast reports NOTHING, so the report is not a constant", () => {
    // ED casts exactly the three roles the bundle stages. A report that named actors here would
    // pass clause (1) and (2) while meaning nothing.
    const cast = resolveScenarioActorCast("ed_chest_pain_priority_v2");
    const bundle = createEdChestPainLocalLearnerRuntimeAssetBundle({ scenarioId: "ed_chest_pain_priority_v2" });
    expect(unstagedCastActors(cast)).toEqual([]);
    expect(bundle.actors.map((actor) => actor.actorId).sort()).toEqual(
      cast.map((entry) => entry.actorId).sort(),
    );
  });

  it("(4) a two-actor case omits the optional family slot instead of inventing an ED spouse", () => {
    const scenarioId = "primary_care_dyslipidemia_joint_pain_v1";
    const declaredIds = resolveScenarioActorCast(scenarioId).map((actor) => actor.actorId).sort();
    const bundledIds = createEdChestPainLocalLearnerRuntimeAssetBundle({ scenarioId })
      .actors.map((actor) => actor.actorId).sort();
    expect(bundledIds).toEqual(declaredIds);
    expect(bundledIds).not.toContain("");
    expect(bundledIds).not.toContain("spouse_anna_hayes_v1");
  });

  it("(5) a cast actor with no slot is named on the faculty bundle and dry-run summary, never in the learner bundle", () => {
    const ward = scenarioBank.find((bankScenario) => bankScenario.scenarioId === "ward_delirium_med_rec_v1");
    if (!ward) throw new Error("ward_delirium_med_rec_v1 missing from the shipped scenario bank");
    const scenario = {
      ...ward,
      actors: [
        ...ward.actors,
        { ...ward.actors[0], actorId: "ward_interpreter_v1", role: "interpreter" },
      ],
    };
    const cast = resolveScenarioActorCast(scenario.scenarioId, scenario as never);
    expect(unstagedCastActors(cast).map((row) => row.actorId)).toEqual(["ward_interpreter_v1"]);

    const bundle = createEdChestPainLocalEncounterRuntimeAssetBundle({
      scenarioId: scenario.scenarioId,
      scenario: scenario as never,
    });
    expect(bundle.warnings).toEqual(["cast_actor_not_staged:ward_interpreter_v1:interpreter"]);

    const learner = createEdChestPainLocalLearnerRuntimeAssetBundle({
      scenarioId: scenario.scenarioId,
      scenario: scenario as never,
    });
    expect(learner.warnings ?? []).not.toContain("cast_actor_not_staged:ward_interpreter_v1:interpreter");
    expect(JSON.stringify(learner)).not.toContain("cast_actor_not_staged");

    const dryRun = buildEncounterFactoryDryRunSummary({
      requestId: "ri19_unstaged_warning_test",
      scenarioId: scenario.scenarioId,
      learnerRuntimeBundle: learner,
      warningIds: bundle.warnings ?? [],
    });
    expect(dryRun.warningIds).toContain("cast_actor_not_staged:ward_interpreter_v1:interpreter");
  });
});
