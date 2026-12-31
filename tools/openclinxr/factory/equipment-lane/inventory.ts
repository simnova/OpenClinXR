/**
 * Rebuild equipment catalogue from scenario bank + builders + GLB map (MADR 0055).
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { scenarioBank } from "@openclinxr/scenario-fixtures/scenario-bank";
import {
  defaultBuilderSymbol,
  defaultLaneFor,
  defaultMidbandStatus,
} from "./lane-policy.js";
import { resolveDeferredNonEquipment, resolveProseToEquipmentId } from "./prose-map.js";
import {
  EQUIPMENT_CATALOG_SCHEMA,
  type EquipmentCatalogDocument,
  type EquipmentCatalogRow,
  type EquipmentLane,
  type EquipmentRuntimeSource,
} from "./types.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

function parseBuilderCases(buildersPath: string): string[] {
  const src = readFileSync(buildersPath, "utf8");
  const ids = [...src.matchAll(/case "([a-z0-9_]+_equipment)":/g)].map((m) => m[1]!);
  return [...new Set(ids)].sort((a, b) => Number(a > b) - Number(a < b));
}

function parseGlbMap(roomEquipmentPath: string): Record<string, string> {
  const src = readFileSync(roomEquipmentPath, "utf8");
  const map: Record<string, string> = {};
  for (const m of src.matchAll(/id:\s*"([a-z0-9_]+)"[^}]*?gltfFileName:\s*"([^"]+\.glb)"/g)) {
    map[m[1]!] = m[2]!;
  }
  return map;
}

function medicalEquipmentDir(): string {
  return path.join(REPO_ROOT, "apps/ui-xr/public/xr-assets/medical-equipment");
}

export function rebuildEquipmentCatalog(repoRoot: string = REPO_ROOT): EquipmentCatalogDocument {
  const buildersPath = path.join(repoRoot, "packages/openclinxr/xr-station/src/station-equipment-builders.ts");
  // Canonical GLB map lives in the room equipment list in
  // @openclinxr/equipment-binding; the station catalog derives from it.
  // Read the canonical list so bank rows resolve their gltfFileName.
  const roomEquipmentPath = path.join(repoRoot, "packages/openclinxr/equipment-binding/src/room-equipment.ts");
  const builderIds = parseBuilderCases(buildersPath);
  const glbMap = parseGlbMap(roomEquipmentPath);
  const glbDir = path.join(repoRoot, "apps/ui-xr/public/xr-assets/medical-equipment");

  // prose → scenarios
  const proseScenarios = new Map<string, string[]>();
  for (const scenario of scenarioBank) {
    const list = (scenario as { equipment?: string[] }).equipment ?? [];
    for (const prose of list) {
      const key = prose.trim();
      const arr = proseScenarios.get(key) ?? [];
      arr.push(scenario.scenarioId);
      proseScenarios.set(key, arr);
    }
  }

  // equipmentId → prose aliases + scenarios
  const idAliases = new Map<string, Set<string>>();
  const idScenarios = new Map<string, Set<string>>();
  const unmappedProse: EquipmentCatalogDocument["unmappedProse"] = [];
  const deferredProse: EquipmentCatalogDocument["deferredProse"] = [];

  for (const [prose, scenarioIds] of proseScenarios) {
    const resolved = resolveProseToEquipmentId(prose);
    if (resolved) {
      if (!idAliases.has(resolved)) idAliases.set(resolved, new Set());
      if (!idScenarios.has(resolved)) idScenarios.set(resolved, new Set());
      idAliases.get(resolved)!.add(prose);
      for (const sid of scenarioIds) idScenarios.get(resolved)!.add(sid);
      continue;
    }
    const deferred = resolveDeferredNonEquipment(prose);
    if (deferred) {
      deferredProse.push({
        prose,
        scenarioIds: [...scenarioIds].sort((a, b) => Number(a > b) - Number(a < b)),
        class: deferred.class,
        reason: deferred.reason,
      });
      continue;
    }
    unmappedProse.push({
      prose,
      scenarioIds: [...scenarioIds].sort((a, b) => Number(a > b) - Number(a < b)),
      recommendedEquipmentId: null,
      reason: "no prose-map entry",
    });
  }

  // Include all builder ids and glb map keys
  const allIds = new Set<string>([...builderIds, ...Object.keys(glbMap), ...idAliases.keys()]);

  const rows: EquipmentCatalogRow[] = [];
  const gltfMissingOnDisk: string[] = [];

  for (const equipmentId of [...allIds].sort((a, b) => Number(a > b) - Number(a < b))) {
    const gltfFileName = glbMap[equipmentId] ?? null;
    const hasGlbFile =
      gltfFileName != null && existsSync(path.join(glbDir, gltfFileName));
    if (gltfFileName && !hasGlbFile) {
      gltfMissingOnDisk.push(`${equipmentId}→${gltfFileName}`);
    }

    // Alias: 12_lead shares cart glb conceptually but map uses ecg_cart_equipment
    let effectiveGlb: string | null = gltfFileName;
    let runtimeSource: EquipmentRuntimeSource = "parametric";
    if (hasGlbFile) {
      runtimeSource = "gltf";
    } else if (equipmentId === "12_lead_ecg_machine_equipment" && glbMap.ecg_cart_equipment) {
      // separate builder id; cart glb is related bank asset
      effectiveGlb = null;
      runtimeSource = "parametric";
    } else if (!builderIds.includes(equipmentId) && !gltfFileName) {
      runtimeSource = "unknown";
    }

    const lane = defaultLaneFor(equipmentId, hasGlbFile);
    const midbandStatus = defaultMidbandStatus(equipmentId, hasGlbFile, lane);

    let kitRecipeId: string | null = null;
    let notes = "";
    if (lane === "modular_kit") {
      kitRecipeId = "ecg_cart_midband_v1_pending_merge";
      notes = "kit on feature/equipment-kit-approach-b — catalogue provisional modular_kit";
    }

    rows.push({
      equipmentId,
      lane,
      runtimeSource,
      gltfFileName: effectiveGlb ?? gltfFileName,
      builderSymbol: builderIds.includes(equipmentId)
        ? defaultBuilderSymbol(equipmentId)
        : null,
      kitRecipeId,
      proseAliases: [...(idAliases.get(equipmentId) ?? [])].sort((a, b) => Number(a > b) - Number(a < b)),
      scenarioIds: [...(idScenarios.get(equipmentId) ?? [])].sort((a, b) => Number(a > b) - Number(a < b)),
      midbandStatus,
      licenceStatus: hasGlbFile ? "internal" : "n/a",
      provenancePath: hasGlbFile
        ? `apps/ui-xr/public/xr-assets/medical-equipment/${gltfFileName}`
        : null,
      ledgerSource: null,
      claimScope: "factory routing + runtime equipment identity",
      notEvidenceFor: ["clinical_accuracy", "quest_readiness", "exam_equivalence"],
      notes,
    });
  }

  const byLane: Record<EquipmentLane, number> = {
    bank: 0,
    thin_parametric: 0,
    modular_kit: 0,
  };
  const byRuntimeSource: Record<string, number> = {};
  for (const r of rows) {
    byLane[r.lane] += 1;
    byRuntimeSource[r.runtimeSource] = (byRuntimeSource[r.runtimeSource] ?? 0) + 1;
  }

  const scenariosWithUnmappedProse = [
    ...new Set(unmappedProse.flatMap((u) => u.scenarioIds)),
  ].sort((a, b) => Number(a > b) - Number(a < b));

  return {
    schemaVersion: EQUIPMENT_CATALOG_SCHEMA,
    measuredAt: new Date().toISOString(),
    claimScope:
      "equipment three-lane catalogue over scenario-bank blueprints + runtime builders (MADR 0054/0055)",
    notEvidenceFor: [
      "clinical_accuracy",
      "quest_readiness",
      "exam_equivalence",
      "photoreal_match",
    ],
    madr: ["0054", "0055"],
    scenarioCount: scenarioBank.length,
    equipmentCount: rows.length,
    rows,
    unmappedProse: unmappedProse.sort((a, b) => a.prose.localeCompare(b.prose)),
    deferredProse: deferredProse.sort((a, b) => a.prose.localeCompare(b.prose)),
    summary: {
      byLane,
      byRuntimeSource,
      gltfMissingOnDisk,
      scenariosWithUnmappedProse,
      deferredProseCount: deferredProse.length,
    },
  };
}

/** Tracked SSOT path (`.openclinxr/` is gitignored in this repo). */
export function catalogPath(repoRoot: string = REPO_ROOT): string {
  return path.join(repoRoot, "docs/openclinxr/equipment-catalog.v1.json");
}

export { medicalEquipmentDir, REPO_ROOT };
