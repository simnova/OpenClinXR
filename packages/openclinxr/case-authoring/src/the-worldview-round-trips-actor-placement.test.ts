import { mergeFormValuesIntoScenario, scenarioToFormValues } from "@openclinxr/case-authoring";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { validateScenario } from "@openclinxr/shared-schemas";
import { describe, expect, it } from "vitest";

/**
 * OBSERVABLE: ActorCard.placement exists on the schema (b5ef5225) and the
 * factory emits Placement from it (e79ef796). actorFromFormValue re-attaches
 * optional members BY NAME. placement is not a name it knows, so a form
 * round-trip drops it. The :288 docstring promising "any future optional
 * fields" is false for this member.
 *
 * MEASURED 2026-08-29 by Claude (agt_8eeadc). scenarioToFormValues does not
 * project placement. actorFromFormValue does not copy preserved.placement.
 *
 * Diagnosis header IMMUTABLE. Flip it.fails → it and append ## FIXED.
 *
 * ## REWRITTEN (SP1, 2026-12-28)
 * The model moved to @openclinxr/case-authoring, so these clauses no longer
 * read its source text (a cross-package filesystem read). They assert the
 * same behaviour — plus the blind-form case the FIXED note below says source
 * slices cannot see — through the public interface.
 */

/**
 * ## FIXED (W11, tsk_250729c006996e58)
 *
 * ORDERING, stated plainly: I did NOT observe this RED fail. The round-trip was already
 * implemented when this plant landed, so both clauses passed on arrival and vitest reported
 * "Expect test to fail". Flipping them is the honest action, not a workaround — but this
 * contract cannot claim to have caught anything.
 *
 * The DEFECT was real and measured independently before the fix: actorFromFormValue
 * constructs a fresh ActorCard and re-attaches members BY NAME (demeanor, hiddenFacts,
 * communicationProfile, bodyMechanics, phenotype), so an optional member with no branch is
 * dropped on export. The docstring at :288 promising "any future optional fields" survive
 * described intent, not mechanism.
 *
 * BEHAVIOUR PROVEN, which these source-text clauses cannot see — both slices would match a
 * variable named `placement` that did nothing:
 *   round-trip authored -> survives
 *   round-trip absent   -> stays undefined (empty is legal, emits no Placement node)
 *   BLIND FORM          -> survives via the `?? preserved?.placement` fallback
 *   faculty edit        -> form value wins over the imported one
 * The blind-form case is the one no clause here reaches: a form that never surfaces the
 * control must not strip authored staging.
 */
const patientId = "patient_robert_hayes_v1";

describe("the worldview round-trips actor placement", () => {
  it("(1) scenarioToFormValues projects actor.placement", () => {
    const basePatient = edChestPainScenario.actors.find((actor) => actor.actorId === patientId);
    const formValues = scenarioToFormValues(edChestPainScenario);
    expect(formValues.actors.find((actor) => actor.actorId === patientId)?.placement).toEqual(
      basePatient?.placement,
    );
    expect(basePatient?.placement).toBeDefined();
  });

  it("(2) actorFromFormValue copies placement onto the merged actor", () => {
    const basePatient = edChestPainScenario.actors.find((actor) => actor.actorId === patientId);
    const edited = mergeFormValuesIntoScenario(
      edChestPainScenario,
      (() => {
        const formValues = scenarioToFormValues(edChestPainScenario);
        const formPatient = formValues.actors.find((actor) => actor.actorId === patientId);
        if (formPatient?.placement) {
          formPatient.placement = {
            ...formPatient.placement,
            supportSurface: "chair",
            plantOffsetMeters: { x: -0.55, y: 0, z: -0.9 },
          };
        }
        return formValues;
      })(),
    );
    expect(validateScenario(edited)).toEqual({ ok: true });
    expect(edited.actors.find((actor) => actor.actorId === patientId)?.placement).toEqual({
      supportSurface: "chair",
      plantOffsetMeters: { x: -0.55, y: 0, z: -0.9 },
    });

    // BLIND FORM: no placement value at all preserves the imported staging.
    const blindValues = scenarioToFormValues(edChestPainScenario);
    const blindPatient = blindValues.actors.find((actor) => actor.actorId === patientId);
    if (blindPatient) {
      blindPatient.placement = undefined;
    }
    const blind = mergeFormValuesIntoScenario(edChestPainScenario, blindValues);
    expect(blind.actors.find((actor) => actor.actorId === patientId)?.placement).toEqual(basePatient?.placement);
  });

  it("(3) COUNTERWEIGHT: communicationProfile still round-trips by name", () => {
    const basePatient = edChestPainScenario.actors.find((actor) => actor.actorId === patientId);
    const merged = mergeFormValuesIntoScenario(edChestPainScenario, scenarioToFormValues(edChestPainScenario));
    expect(merged.actors.find((actor) => actor.actorId === patientId)?.communicationProfile).toEqual(
      basePatient?.communicationProfile,
    );
  });
});

// NOT TESTED: live form Select; bank backfill; #167.
