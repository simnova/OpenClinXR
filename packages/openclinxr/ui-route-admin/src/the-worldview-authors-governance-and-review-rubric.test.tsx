import {
  createEmptyScenarioDraft,
  mergeFormValuesIntoScenario,
  scenarioToFormValues,
} from "@openclinxr/case-authoring";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { validateScenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";

/**
 * OBSERVABLE: ScenarioSchema.review, reviewRubric, and governance are
 * merge-preserved. Faculty worldview cannot see or tweak Q4 review gates,
 * rubric items, or scoreUseLabel on the case they are compiling.
 *
 * MEASURED 2026-08-29. mergeFormValuesIntoScenario comment
 * case-authoring-model.ts:339-340 "preserving every field the form does not
 * expose (review gates, governance, rubric)". ScenarioFormValues has none of
 * those keys (case-authoring-model.ts:174-191).
 *
 * Diagnosis header IMMUTABLE. Flip it.fails → it and append ## FIXED.
 *
 * ## REWRITTEN (SP1, 2026-12-28)
 * The model moved to @openclinxr/case-authoring, so these clauses no longer
 * read its source text (a cross-package filesystem read). They assert the
 * same behaviour through the public interface: form values carry governance
 * and reviewRubric, edited values round-trip onto the scenario, members the
 * form does not surface are preserved from the base, and the empty draft
 * still ships formative governance.
 */

describe("the worldview authors governance and review rubric", () => {
  it("(1) ScenarioFormValues includes governance", () => {
    const formValues = scenarioToFormValues(edChestPainScenario);
    expect(formValues.governance).toEqual(edChestPainScenario.governance);
    formValues.governance = {
      ...formValues.governance,
      validationLimitations: ["Edited limitation for this station."],
    };
    const merged = mergeFormValuesIntoScenario(edChestPainScenario, formValues);
    expect(validateScenario(merged)).toEqual({ ok: true });
    expect(merged.governance.validationLimitations).toEqual(["Edited limitation for this station."]);
    // Members the form does not surface survive from the base.
    expect(merged.governance.requiredReviewerRoles).toEqual(edChestPainScenario.governance.requiredReviewerRoles);
    expect(merged.governance.sourceIds).toEqual(edChestPainScenario.governance.sourceIds);
    expect(merged.governance.safetyCriticalTraceTags).toEqual(
      edChestPainScenario.governance.safetyCriticalTraceTags,
    );
    expect(merged.governance.hiddenFactPolicy).toEqual(edChestPainScenario.governance.hiddenFactPolicy);
  });

  it("(2) ScenarioFormValues includes reviewRubric", () => {
    const formValues = scenarioToFormValues(edChestPainScenario);
    expect(formValues.reviewRubric).toEqual(edChestPainScenario.reviewRubric);
    const firstRow = formValues.reviewRubric?.[0];
    if (firstRow) {
      firstRow.label = "Edited focused history";
    }
    const merged = mergeFormValuesIntoScenario(edChestPainScenario, formValues);
    expect(validateScenario(merged)).toEqual({ ok: true });
    expect(merged.reviewRubric?.[0]?.label).toBe("Edited focused history");
  });

  it("(3) COUNTERWEIGHT: createEmptyScenarioDraft still ships formative governance", () => {
    expect(createEmptyScenarioDraft().governance.scoreUseLabel).toBe("formative_local_only");
  });
});

// NOT TESTED: #167 never; validated_summative; clinical review quality.

// ## FIXED (tsk_3007002d210229a8)
// ScenarioFormValues now carries governance (Scenario["governance"]) and
// reviewRubric (Scenario["reviewRubric"]); scenarioToFormValues projects them
// and mergeFormValuesIntoScenario round-trips them (form-authored governance wins,
// hidden members fall back to the base). CaseAuthoringWorkbench surfaces bounded
// faculty controls: scoreUseLabel/validationStage Selects exclude validated_summative
// and stage_3_validated, stage_0 is never auto-approved, and rubric items are
// editable rows. createEmptyScenarioDraft still ships
// scoreUseLabel: "formative_local_only" / stage_0_synthetic_draft (clause 3).
