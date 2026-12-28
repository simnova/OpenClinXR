import { mergeFormValuesIntoScenario, scenarioToFormValues } from "@openclinxr/case-authoring";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { validateScenario } from "@openclinxr/shared-schemas";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * OBSERVABLE: openingUtterance is on ActorCardSchema and missing from
 * ScenarioActorFormValue. eventSchedule ALREADY has a Form.List editor
 * (case-authoring-workbench.tsx Scenario steps card). Do not build a second
 * schedule editor. Wire openingUtterance and bind schedule rows to Dialogue
 * compile nodes.
 *
 * MEASURED 2026-08-29. grep openingUtterance in apps/ui-admin/src = 0.
 * eventSchedule Form.List at case-authoring-workbench.tsx:400-431 with Add
 * scenario step / Remove step.
 *
 * WITHDRAWN: "form has no eventSchedule editor" — false. That was the W9
 * card objective at create. Follow this measurement.
 *
 * Diagnosis header IMMUTABLE. Flip it.fails → it and append ## FIXED.
 *
 * ## FIXED (W9 tsk_f656ab227bdd5d1f)
 * ScenarioActorFormValue and ActorFields bind openingUtterance. eventSchedule Form.List remains.
 *
 * ## REWRITTEN (SP1, 2026-12-28)
 * The model moved to @openclinxr/case-authoring, so (1) no longer reads its
 * source text (a cross-package filesystem read). It asserts the same behaviour
 * through the public interface: the form value carries openingUtterance and an
 * edit round-trips onto the merged actor. (2) and (3) still read the
 * workbench, which stays here.
 */

const SRC = dirname(fileURLToPath(import.meta.url));
const BENCH = readFileSync(join(SRC, "case-authoring-workbench.tsx"), "utf8");

const patientId = "patient_robert_hayes_v1";

describe("the worldview authors openingUtterance (schedule editor already exists)", () => {
  it("(1) ScenarioActorFormValue includes openingUtterance", () => {
    const basePatient = edChestPainScenario.actors.find((actor) => actor.actorId === patientId);
    const formValues = scenarioToFormValues(edChestPainScenario);
    const formPatient = formValues.actors.find((actor) => actor.actorId === patientId);
    expect(formPatient?.openingUtterance).toBe(basePatient?.openingUtterance);
    if (formPatient) {
      formPatient.openingUtterance = "It hurts right here, doctor.";
    }
    const merged = mergeFormValuesIntoScenario(edChestPainScenario, formValues);
    expect(validateScenario(merged)).toEqual({ ok: true });
    expect(merged.actors.find((actor) => actor.actorId === patientId)?.openingUtterance).toBe(
      "It hurts right here, doctor.",
    );
  });

  it("(2) ActorFields bind an openingUtterance control", () => {
    expect(BENCH).toMatch(/openingUtterance/);
  });

  it("(3) COUNTERWEIGHT: eventSchedule Form.List editor remains", () => {
    expect(BENCH).toContain('Form.List name="eventSchedule"');
    expect(BENCH).toContain("Add scenario step");
  });
});

// NOT TESTED: live Mock Dialogue; clinical wording; #167.
