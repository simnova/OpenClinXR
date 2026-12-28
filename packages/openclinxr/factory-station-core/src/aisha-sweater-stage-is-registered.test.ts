import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { POST_EXPORT_STAGE_REGISTRY } from "@openclinxr/factory-station-core/runner";

/**
 * AISHA-SWEATER-POKE-THROUGH stage registration (tsk_4c6a7143f7dff5e0).
 *
 * The sweater-stage hide move stays a registered post-export tool
 * (tools/openclinxr/asset-pipeline/makeclothes/rehide-aisha-shoulder-skin.py,
 * E9 rehide-poking-skin.py precedent).
 *
 * W6 (aisha-anny-body): the manifest was rewritten for the new W5 body P.
 * The rehide stage is NOT replayed there — the tool refuses any input whose
 * sha256 is not its pinned old-body pre-image, and its 20-face selection is
 * ordinals of that byte stream — but the registry entry is kept so the
 * mutation contract stays queryable. The manifest must instead replay the
 * remaining lineage stages with every postExport tool registered, and must
 * document the dropped lineage stages (L6 rehide, L7a swap transplant, L8
 * pre-swap mouth deltas) in excluded with measurement notes.
 */

const TOOL = "tools/openclinxr/asset-pipeline/makeclothes/rehide-aisha-shoulder-skin.py";
const MANIFEST_REL =
  "tools/openclinxr/asset-pipeline/humanoid-chain/manifests/mpfb-ob-patient-aisha.post-export.json";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..", "..", "..");

describe("aisha sweater stage is registered", () => {
  it("registers the aisha rehide tool with the E9 mutation contract", () => {
    const stage = POST_EXPORT_STAGE_REGISTRY[TOOL];
    expect(stage, `registry carries ${TOOL}`).toBeDefined();
    expect(stage?.mutates).toEqual(["body-primitive-indices", "hidden-skin-indices"]);
    expect(stage?.preserves).toEqual(["vertex-attributes", "morph-targets"]);
  });

  it("ships a post-export manifest whose postExport tools are all registered", () => {
    const path = join(REPO_ROOT, MANIFEST_REL);
    expect(existsSync(path), `manifest exists at ${MANIFEST_REL}`).toBe(true);
    const raw = JSON.parse(readFileSync(path, "utf8")) as {
      actorId: string;
      stages: Array<{ id: string; tool: string; postExport?: boolean }>;
      excluded: Array<{ id: string; name: string; reason: string; note: string }>;
    };
    expect(raw.actorId, "manifest actor").toBe("mpfb-ob-patient-aisha");
    // Mirrors run-chain validateManifest: every postExport stage's tool must
    // be registered (the real loader enforces this again at S3 replay).
    const postExport = raw.stages.filter((s) => s.postExport === true);
    expect(postExport.length, "manifest carries post-export stages").toBeGreaterThan(0);
    for (const stage of postExport) {
      expect(
        POST_EXPORT_STAGE_REGISTRY[stage.tool],
        `stage ${stage.id} tool is registered: ${stage.tool}`,
      ).toBeDefined();
    }
    // W6: the rehide is keyed to the old body and cannot replay on P; it
    // must be documented in excluded, not silently dropped.
    const dropped = new Set((raw.excluded ?? []).map((e) => e.id));
    for (const id of ["L6", "L7a", "L8"]) {
      expect(dropped.has(id), `excluded documents dropped lineage stage ${id}`).toBe(true);
    }
    for (const e of raw.excluded ?? []) {
      expect(e.note.length, `excluded ${e.id} carries a measurement note`).toBeGreaterThan(0);
    }
  });
});
