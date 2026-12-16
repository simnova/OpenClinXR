// Licence clearance for the fabric scans apply_garment_fabric_maps.py bakes into cast garment images.
// selected-scene-asset-lineage.ts walks every image named FABRIC_IMAGE_PREFIX<scan>_ through these rows.
import type { SubcomponentClearance } from "../../evidence/licence/selected-scene-asset-lineage.js";

export const FABRIC_IMAGE_PREFIX = "openclinxr_fabric_";

const fabricScan = (scan: string, use: string): SubcomponentClearance => ({
  meshMatch: `${FABRIC_IMAGE_PREFIX}${scan}_`,
  component: `Poly Haven ${scan} fabric scan (${use})`,
  licenceRecordPath: "docs/openclinxr/asset-licence-records/row-53-poly-haven-fabric-scans.json",
  requiredRecordPhrases: ["CC0", `\`${scan}\``],
  rights: "cc0",
  redistributable: true,
  publicRenderCleared: true,
});

export const FABRIC_SCAN_CLEARANCE: readonly SubcomponentClearance[] = [
  fabricScan("terlenka", "lab coat, trousers"),
  fabricScan("stretch_poplin", "scrubs"),
  fabricScan("cotton_jersey", "T-shirts"),
  fabricScan("rough_linen", "hospital gown"),
  fabricScan("denim_fabric_03", "jeans normal and ORM"),
];
