/**
 * Public evidence-viseme subpath: viseme, jaw, and morph drives for evidence
 * consumers (consumer-driven contracts, class "evidence").
 *
 * Narrow re-export — only the symbols real evidence consumers bind.
 * Apps/ui-xr keeps "."; packages and tools use their own entrypoints.
 * Since surface S8 (2026-12-18) every other name this entry used to re-export
 * is published only by its canonical entry (one entry per name).
 */
export {
  JAW_OPEN_TEETH_CLEAR_RADIANS,
} from "@xr-dialogue-lib/viseme-core";
