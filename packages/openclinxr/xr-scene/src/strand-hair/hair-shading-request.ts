import type { StrandHairShading } from "./strand-hair.js";

/** Only the exact opt-in selects advanced shading; absent/invalid retains legacy. */
export function requestedHairShading(search: string): StrandHairShading {
  return new URLSearchParams(search).get("hairShading") === "advanced" ? "advanced" : "legacy";
}

/** A36: ?hairTransportCellMm=<mm> (finite 1..20mm parses; creation validates). Internal module (not a published entry). */
export function parseTransportCellParam(search: string): number | undefined {
  const raw = new URLSearchParams(search).get("hairTransportCellMm");
  if (raw === null) return undefined;
  const mm = Number(raw);
  if (!Number.isFinite(mm) || !(mm >= 1 && mm <= 20)) {
    throw new Error(`strand hair: hairTransportCellMm=${raw} out of range 1..20 — refusing`);
  }
  return mm / 1000;
}

/** A37: ?hairTransportGrid=single10|single5|phase8 (alias ?hairTransportReconstruction=). */
export function parseTransportReconstructionParam(search: string): "single10" | "single5" | "phase8" | undefined {
  const params = new URLSearchParams(search);
  const raw = params.get("hairTransportGrid") ?? params.get("hairTransportReconstruction");
  if (raw === null) return undefined;
  if (raw === "single10" || raw === "single5" || raw === "phase8") return raw;
  throw new Error(`strand hair: hairTransportGrid=${raw} unsupported (single10|single5|phase8) — refusing`);
}

/** A37: ?hairTransportAnchorMm=x,y,z phase8 anchor in millimetres. */
export function parseTransportAnchorParam(search: string): [number, number, number] | undefined {
  const raw = new URLSearchParams(search).get("hairTransportAnchorMm");
  if (raw === null) return undefined;
  const parts = raw.split(",").map((s) => Number(s.trim()));
  if (parts.length !== 3 || parts.some((v) => !Number.isFinite(v) || Math.abs(v) > 20)) {
    throw new Error(`strand hair: hairTransportAnchorMm=${raw} needs x,y,z within ±20mm — refusing`);
  }
  const [x, y, z] = parts as [number, number, number];
  return [x / 1000, y / 1000, z / 1000];
}

/** A38: ?hairDirectExtinction=scalar|projected4 (opt-in diagnostic; default scalar). */
export function parseDirectExtinctionParam(search: string): "scalar" | "projected4" | undefined {
  const raw = new URLSearchParams(search).get("hairDirectExtinction");
  if (raw === null) return undefined;
  if (raw === "scalar" || raw === "projected4") return raw;
  throw new Error(`strand hair: hairDirectExtinction=${raw} unsupported (scalar|projected4) — refusing`);
}

/** A36: ?hairTransportShiftMm=x,y,z in millimetres relative to the fine grid origin. */
export function parseTransportShiftParam(search: string): [number, number, number] | undefined {
  const raw = new URLSearchParams(search).get("hairTransportShiftMm");
  if (raw === null) return undefined;
  const parts = raw.split(",").map((s) => Number(s.trim()));
  if (parts.length !== 3 || parts.some((v) => !Number.isFinite(v) || Math.abs(v) > 20)) {
    throw new Error(`strand hair: hairTransportShiftMm=${raw} needs x,y,z within ±20mm — refusing`);
  }
  const [x, y, z] = parts as [number, number, number];
  return [x / 1000, y / 1000, z / 1000];
}
