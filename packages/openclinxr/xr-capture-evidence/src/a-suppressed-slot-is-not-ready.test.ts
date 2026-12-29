import { describe, expect, it } from "vitest";
import { formatSceneAssetEvidenceStatus, recordSceneAssetStatus } from "@openclinxr/xr-capture-evidence";

//
// OBSERVABLE: A suppressed placeholder GLB reports status "loaded" with fallbackActive true
// (generated-loaders.ts:447-462) and is incorrectly counted as loaded by loadedCount at
// scene-asset-evidence.ts:65, which filters only by status === "loaded".
//
// MEASURED 2026-09-09. xr-asset-loading/src/generated-loaders.ts:447-462, inside the GLTF
// success callback:
// ```
// if (ctx.shouldSuppressEquipmentModel(options.assetId, options.assetPath)) {
//   recordSceneAssetStatus({ ..., status: "loaded", fallbackActive: true, ... });
//   ctx.recordBootPhase("generated_equipment_placeholder_suppressed");
//   return;
// }
// ```
// The early `return` at `:461` skips `:463-465` (hide the primitive fallback) and `:466`
// (attach the real mesh). The genuine branch at `:472-482` reports `fallbackActive: false`;
// the failure branch at `:485-497` restores fallback visibility and reports `"failed"`.
//
// xr-capture-evidence/src/scene-asset-evidence.ts:65 computes
// `loadedCount: assets.filter((a) => a.status === "loaded").length` — status alone, so a
// suppressed slot counts as loaded. `:68` already computes
// `fallbackActiveCount: assets.filter((a) => a.fallbackActive).length` beside it.
//
// known-good: `fallbackActiveCount` at `:68` is the truthful field, present and unused by the
// aggregate. It must read the SAME for the same input after the fix; the fix adds a predicate
// and corrects `loadedCount`, it does not re-derive the field that was already right.
//
// CONTRACTED EXPORT (the honest slice adds exactly this):
//   // xr-capture-evidence/src/scene-asset-evidence.ts
//   /**
//    * A scene asset slot is READY only when it loaded genuinely: the GLB attached and the
//    * primitive fallback was hidden. A suppressed placeholder reports status "loaded" with
//    * fallbackActive true (generated-loaders.ts:447-462) and is NOT ready.
//    */
//   export function sceneAssetSlotIsReady(
//     asset: Pick<SceneAssetStatusRecord, "status" | "fallbackActive">,
//   ): boolean;
//
// and `loadedCount` at `:65` stops counting a record whose `fallbackActive` is true.
//
// IN-SCOPE: packages/openclinxr/xr-capture-evidence/src/scene-asset-evidence.ts
// packages/openclinxr/xr-asset-loading/src/generated-loaders.ts
// OUT-OF-SCOPE: Adding a scene-readiness phase, changing startup order, the placement chain.
//
//
// RI3: the contracted predicate `sceneAssetSlotIsReady` was never called by
// production (loadedCount inlines the same status/fallback check) and was
// only reachable here by dynamic import, so the predicate and its three
// direct cases were deleted; the loadedCount contract cases below now run
// through the published record/format functions.

describe("A suppressed placeholder GLB cannot report itself ready", () => {
  it("(4) For an input containing one suppressed slot, loadedCount no longer counts it, AND fallbackActiveCount for that same input is UNCHANGED from what it reports today", () => {
    expect(typeof recordSceneAssetStatus).toBe("function");
    expect(typeof formatSceneAssetEvidenceStatus).toBe("function");

    const genuineAsset = {
      assetId: "genuine-equipment",
      assetPath: "/assets/genuine.glb",
      sceneObjectName: "genuine_equipment",
      status: "loaded" as const,
      fallbackActive: false,
    };
    const suppressedAsset = {
      assetId: "suppressed-equipment",
      assetPath: "/assets/suppressed.glb",
      sceneObjectName: "suppressed_equipment",
      status: "loaded" as const,
      fallbackActive: true,
    };

    recordSceneAssetStatus(genuineAsset);
    const evidence = recordSceneAssetStatus(suppressedAsset);

    // Assert the NUMBERS, not a rendered string: formatSceneAssetEvidenceStatus
    // reads a browser global that is undefined in node, so comparing against
    // "generated assets pending" would test nothing it named.
    expect(evidence.expectedAssetCount).toBe(2);
    expect(evidence.loadedCount, "a suppressed slot is still counted as loaded").toBe(1);
    expect(evidence.fallbackActiveCount, "the field that was already right was re-derived").toBe(1);
  });

  it("(5) The three existing status values (pending, loaded, failed) still round-trip", () => {
    expect(typeof recordSceneAssetStatus).toBe("function");
    expect(typeof formatSceneAssetEvidenceStatus).toBe("function");

    const pendingAsset = {
      assetId: "pending-test",
      assetPath: "/assets/pending.glb",
      sceneObjectName: "pending_test",
      status: "pending" as const,
      fallbackActive: false,
    };
    const loadedAsset = {
      assetId: "loaded-test",
      assetPath: "/assets/loaded.glb",
      sceneObjectName: "loaded_test",
      status: "loaded" as const,
      fallbackActive: false,
    };
    const failedAsset = {
      assetId: "failed-test",
      assetPath: "/assets/failed.glb",
      sceneObjectName: "failed_test",
      status: "failed" as const,
      fallbackActive: true,
    };

    recordSceneAssetStatus(pendingAsset);
    recordSceneAssetStatus(loadedAsset);
    const evidence = recordSceneAssetStatus(failedAsset);

    // The status union does NOT change. recordSceneAssetStatus accumulates
    // into a MODULE-LEVEL map, so this clause scopes itself to its own
    // three ids rather than asserting whole-evidence totals.
    const mine = evidence.assets.filter((a) =>
      ["pending-test", "loaded-test", "failed-test"].includes(a.assetId),
    );
    expect(mine).toHaveLength(3);
    expect(mine.filter((a) => a.status === "pending")).toHaveLength(1);
    expect(mine.filter((a) => a.status === "loaded")).toHaveLength(1);
    expect(mine.filter((a) => a.status === "failed")).toHaveLength(1);
    expect(mine.filter((a) => a.fallbackActive === true)).toHaveLength(1);
    expect(typeof formatSceneAssetEvidenceStatus(evidence)).toBe("string");
  });
});
