import { authoredEnvironment, mergeFormValuesIntoScenario, scenarioToFormValues } from "@openclinxr/case-authoring";
import { edChestPainScenario } from "@openclinxr/scenario-fixtures/ed-chest-pain";
import { validateScenario } from "@openclinxr/shared-schemas";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * OBSERVABLE: picking environmentId derives name+description from
 * ENVIRONMENT_SHELL_DESCRIPTORS. Infinigen seed lives in PROVENANCE.md, not
 * the case. Faculty cannot rename the room or record the bake seed on the
 * worldview (W6 owns the prompt text).
 *
 * MEASURED 2026-08-29. authoredEnvironment (case-authoring-model.ts:331-336)
 * copies displayName into both name and description. infinigen-environment-assets.ts
 * "Seed/predicate facts live in PROVENANCE.md, not here."
 *
 * Diagnosis header IMMUTABLE. Flip it.fails → it and append ## FIXED.
 *
 * ## FIXED (W19 tsk_4f28fcd8d4afdca9)
 * ScenarioFormValues carries environmentName, environmentDescription, infinigenSeed.
 * EncounterEnvironmentPanel authors those fields; merge writes name/description/seed
 * onto scenario.environment instead of copying displayName twice.
 *
 * ## REWRITTEN (SP1, 2026-12-28)
 * The model moved to @openclinxr/case-authoring, so (1) no longer reads its
 * source text (a cross-package filesystem read). It asserts the same behaviour
 * through the public interface: form values carry the three fields and merge
 * writes them onto scenario.environment. (2) still reads the panel, which
 * stays here.
 */

const SRC = dirname(fileURLToPath(import.meta.url));
const ENV = readFileSync(join(SRC, "encounter-environment-panel.tsx"), "utf8");

describe("the worldview authors environment name, description, and seed", () => {
  it("(1) ScenarioFormValues includes environment name or infinigenSeed", () => {
    const formValues = scenarioToFormValues(edChestPainScenario);
    formValues.environmentName = "Faculty ED bay";
    formValues.environmentDescription = "Renamed for this station";
    formValues.infinigenSeed = "seed-42";
    const merged = mergeFormValuesIntoScenario(edChestPainScenario, formValues);
    expect(validateScenario(merged)).toEqual({ ok: true });
    expect(merged.environment).toMatchObject({
      environmentId: edChestPainScenario.environment?.environmentId,
      name: "Faculty ED bay",
      description: "Renamed for this station",
      infinigenSeed: "seed-42",
    });
    // The derivation the merge uses: authored prose wins, blank falls back to
    // the registered shell's displayName.
    expect(
      authoredEnvironment("ed_exam_bay_v1", { environmentName: "  ", environmentDescription: "", infinigenSeed: " " }),
    ).toMatchObject({ environmentId: "ed_exam_bay_v1", name: "Emergency department exam bay" });
  });

  it("(2) COUNTERWEIGHT: environmentId Select remains", () => {
    expect(ENV).toMatch(/name="environmentId"/);
  });
});

// NOT TESTED: live Infinigen bake; geometry budget; #167.
