// Re-observe the supine control freeze after the -r114 eye swaps (items 18z50-18z51), attributed.
import {
  produceSupineControlFreeze,
  writeSupineControlFreeze,
} from "../../../../../evidence/supine-control-freeze/supine-control-freeze.ts";

const result = produceSupineControlFreeze({
  observedBy: "minimax-skin-station lane, eye plan Step 11 (items 18z50-18z51)",
  observedAtIso: new Date().toISOString(),
  reason:
    "Kevin, ob-patient-aisha, family-partner and physician GLBs moved by apply_vitruvian_eye_texture.py (-r114 iris image only, every other image byte-identical); all rows recomputed.",
});
if (!result.produced) throw new Error(result.reason);
writeSupineControlFreeze(result.freeze);
console.log(JSON.stringify(result.freeze.assetSha256ByPath, null, 1));
