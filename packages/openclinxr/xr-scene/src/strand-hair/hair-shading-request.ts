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
