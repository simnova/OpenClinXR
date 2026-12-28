import { mergeFormValuesIntoScenario, scenarioToFormValues } from "@openclinxr/case-authoring";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { validateScenario } from "@openclinxr/shared-schemas";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * OBSERVABLE: communicationProfile is merge-preserved from the imported actor
 * and has no form fields. Faculty cannot change Satir style from the worldview.
 *
 * MEASURED 2026-08-29. ScenarioActorFormValue (case-authoring-model.ts:193-202)
 * has actorId, role, displayName, demeanor, hiddenFacts, habitus, touchResponses,
 * phenotype. actorFromFormValue copies communicationProfile from preserved only
 * (:304-306). CaseAuthoringWorkbench ActorFields has no communicationProfile Input.
 *
 * Diagnosis header IMMUTABLE. Flip it.fails → it and append ## FIXED.
 *
 * ## FIXED (W8)
 * 2026-08-29. ScenarioActorFormValue includes communicationProfile.
 * ActorFields bind communicationProfile.style. Merge prefers form style
 * over preserved; schema fillers for a new profile are not clinical copy.
 *
 * ## REWRITTEN (SP1, 2026-12-28)
 * The model moved to @openclinxr/case-authoring, so (1) and (3) no longer read
 * its source text (a cross-package filesystem read). They assert the same
 * behaviour through the public interface: the form value carries the profile,
 * a form style edit wins on merge, and a blind form (no profile value) keeps
 * the preserved profile. (2) still reads the workbench, which stays here.
 */

const SRC = dirname(fileURLToPath(import.meta.url));

const patientId = "patient_robert_hayes_v1";

describe("the worldview authors communicationProfile", () => {
  it("(1) ScenarioActorFormValue includes communicationProfile", () => {
    const basePatient = edChestPainScenario.actors.find((actor) => actor.actorId === patientId);
    const formValues = scenarioToFormValues(edChestPainScenario);
    const formPatient = formValues.actors.find((actor) => actor.actorId === patientId);
    expect(formPatient?.communicationProfile).toEqual(basePatient?.communicationProfile);

    if (formPatient?.communicationProfile) {
      formPatient.communicationProfile = { ...formPatient.communicationProfile, style: "angry_family_member" };
    }
    const merged = mergeFormValuesIntoScenario(edChestPainScenario, formValues);
    expect(validateScenario(merged)).toEqual({ ok: true });
    expect(merged.actors.find((actor) => actor.actorId === patientId)?.communicationProfile?.style).toBe(
      "angry_family_member",
    );
    // Members the form does not expose ride along with the preserved profile.
    expect(merged.actors.find((actor) => actor.actorId === patientId)?.communicationProfile?.intensity).toBe(
      basePatient?.communicationProfile?.intensity,
    );
  });

  it("(2) ActorFields bind a communicationProfile control", () => {
    const bench = readFileSync(join(SRC, "case-authoring-workbench.tsx"), "utf8");
    expect(bench).toMatch(/communicationProfile/);
  });

  it("(3) COUNTERWEIGHT: merge still copies a preserved profile when present", () => {
    const basePatient = edChestPainScenario.actors.find((actor) => actor.actorId === patientId);
    const formValues = scenarioToFormValues(edChestPainScenario);
    const formPatient = formValues.actors.find((actor) => actor.actorId === patientId);
    if (formPatient) {
      formPatient.communicationProfile = undefined;
    }
    const merged = mergeFormValuesIntoScenario(edChestPainScenario, formValues);
    expect(merged.actors.find((actor) => actor.actorId === patientId)?.communicationProfile).toEqual(
      basePatient?.communicationProfile,
    );
  });
});

// NOT TESTED: live dialogue; clinical validity of Satir styles; #167.
