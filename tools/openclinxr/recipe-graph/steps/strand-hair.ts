import { HAIR_LABELS } from "@openclinxr/factory-stations/hair-menu";
import type { RecipeStepDef } from "../types.js";

/**
 * Plain-words colour labels for this step's colour choices, keyed by the
 * material hex values choicesFrom collects from strand-hair.json. Derived
 * from the one label table in hair_generate/menu.ts (HAIR_LABELS, exported
 * by @openclinxr/factory-stations) — no second table here. A collected hex
 * with no entry simply has no plain label.
 */
export const strandHairColourLabels: Readonly<Record<string, string>> = Object.fromEntries(
  // Reversed so the first name wins: "gray" repeats the hex of "grey" and is only a spelling.
  [...HAIR_LABELS.colours].reverse().map((c) => [c.materialHex, c.label]),
);

/**
 * Strand hair (legacy cast route): finishes one hairbox groom onto the actor.
 * The GLB is only read (the tool never writes it), but the two outputs are
 * derived beside the input — `<actor>.cxrhair` and the `strand-hair.json`
 * index land in the GLB's own directory — so the node still owns a copy
 * under its own stage dir (same copy-first mechanism as in-place tools):
 * copyBefore seeds it from eye_texture, the flag points at the copy, and the
 * sidecars land beside the copy. Re-running on a finished GLB is valid: the
 * GLB is read-only input and the sidecars are rewritten beside the copy (the
 * repo strand-hair.json is untouched). The groom directory (a hairbox
 * output: hair.cxrhair + manifest.json) and the colour come from recorded
 * defaults unless an override supplies them; frizz/smooth/clearance keep
 * the tool's own parser defaults.
 *
 * Required-arg sources (Aisha):
 * - glb: artifact eye_texture.glb (step wiring), shipped-GLB seeded when missing.
 * - groom: param default = the hairbox groom whose request matches Aisha's
 *   shipped hair: /Volumes/files/openclinxr-assets/store/strand-hair-2026-12-13/groom/ob2
 *   (request description "shoulder-length straight dark brown hair with a
 *   center part" === the source text recorded for mpfb-ob-patient-aisha.glb
 *   in the repo data file apps/ui-xr/public/generated-humanoids/strand-hair.json;
 *   avatar field points at Aisha's GLB; hair.cxrhair byte-size 1157812 ===
 *   the shipped .cxrhair size — sibling ob1 differs at 1156532 B).
 *   The tool documents the layout (`hair.cxrhair` and `manifest.json`).
 * - colour: param (override-routed). Resolution: override, then the recorded
 *   default "#5a4233". The case phenotype hair_color is NOT read here: every
 *   case authors a token ("dark_brown", "black"), the tool writes the string
 *   verbatim into strand-hair.json, and the runtime parses that as a colour,
 *   so a token would ship as an unparseable colour. The recorded default is
 *   the exact colour recorded for mpfb-ob-patient-aisha.glb in the repo data
 *   file strand-hair.json, which the tool itself writes (ship_strand_hair.py
 *   docstring: "the actor's entry in `strand-hair.json` next to the GLB").
 *   The tool performs no colour validation — it writes the string verbatim —
 *   so the dropdown lists the colours the tool has previously accepted, read
 *   from that same index file.
 * Dropdowns: the tool declares no choices for either. groom lists the
 * hairbox groom dirs (each holding the hair.cxrhair the tool reads);
 * colour lists the distinct accepted colours from the tool-written index.
 */
export const strandHairStep: RecipeStepDef = {
  stepId: "strand_hair",
  title: "Strand hair (groom finish)",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/hair/strand-hair/ship_strand_hair.py",
  runKind: "python",
  bind: {
    glb: { from: "artifact", ref: "eye_texture.glb" },
    groom: { from: "param" },
    colour: { from: "param" },
  },
  paramDefaults: {
    groom: "/Volumes/files/openclinxr-assets/store/strand-hair-2026-12-13/groom/ob2",
    colour: "#5a4233",
  },
  choicesFrom: {
    groom: {
      glob: "/Volumes/files/openclinxr-assets/store/strand-hair-2026-12-13/groom/*/hair.cxrhair",
      capture: "(.*)/hair\\.cxrhair",
    },
    colour: {
      glob: "apps/ui-xr/public/generated-humanoids/strand-hair.json",
      capture: "json:color",
    },
  },
  inPlace: { dest: "glb" },
  outputs: [
    { name: "groom", kind: "other", path: "{inDir}/{inStem}.cxrhair" },
    { name: "index", kind: "json", path: "{inDir}/strand-hair.json" },
  ],
};

/**
 * G1 supplied route: the hair_generate station makes the groom for this
 * person (style, colour, seed, age, sex from the resolved case plus picks)
 * through its CLI. The GLB is read only; outputs land in the node's own
 * out dir (hair.cxrhair, manifest.json, strand-hair.json), never beside a
 * tracked file. Choices for style/colour are the station menu for this
 * person (compile sets them per actor from HAIR_STYLE_MENU/HAIR_COLOURS);
 * a saved case/pick value outside that menu stays shown as unset ("Choose
 * again" on the page) and is never silently mapped. Booleans `install` and
 * `plan` stay off; `color` is the CLI's spelling alias, hidden here.
 */
export const hairGenerateStep: RecipeStepDef = {
  stepId: "strand_hair",
  title: "Strand hair (hair_generate station)",
  family: "actor",
  tool: "tools/openclinxr/asset-pipeline/hair/hair-station-cli.ts",
  runKind: "node",
  bind: {
    "actor-id": { from: "case", pointer: "/actorId" },
    glb: { from: "artifact", ref: "eye_texture.glb" },
    "style-id": { from: "param" },
    colour: { from: "param" },
    seed: { from: "param" },
    age: { from: "param" },
    sex: { from: "param" },
    out: { from: "output", name: "groomDir" },
  },
  paramCaseRead: {
    "style-id": "/phenotype/hair_style",
    colour: "/phenotype/hair_color",
    age: "/phenotype/age",
  },
  outputs: [
    { name: "groomDir", kind: "dir", path: "{runDir}/{stem}/strand_hair" },
    { name: "groom", kind: "other", path: "{runDir}/{stem}/strand_hair/hair.cxrhair" },
    { name: "manifest", kind: "json", path: "{runDir}/{stem}/strand_hair/manifest.json" },
    { name: "index", kind: "json", path: "{runDir}/{stem}/strand_hair/strand-hair.json" },
  ],
  hide: ["color", "plan", "install"],
};
