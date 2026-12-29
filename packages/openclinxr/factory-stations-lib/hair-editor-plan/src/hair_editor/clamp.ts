import { rangeFor } from "./ranges.js";

/** Hair Editor slider clamping to the spec bounds (ranges.ts). */

export type ClampError = { error: string };
export type ClampResult = number | number[] | ClampError;

export function isClampError(value: unknown): value is ClampError {
  return (
    value !== null && typeof value === "object" && !Array.isArray(value) && "error" in (value as Record<string, unknown>)
  );
}

export function clampParam(name: string, value: unknown, family: string): ClampResult {
  if (name === "color1" || name === "color2") {
    if (!Array.isArray(value) || value.length !== 4) return { error: `${name} must be RGBA length 4` };
    for (const channel of value) {
      if (typeof channel !== "number" || !Number.isFinite(channel)) return { error: `${name} channels must be numbers` };
    }
    const clamped = (value as number[]).map((channel) => Math.min(1, Math.max(0, channel)));
    clamped[3] = 1;
    return clamped;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return { error: `${name} must be a number` };
  const range = rangeFor(name, family);
  if (range === null) return { error: `unknown slider ${name}` };
  return Math.min(range.max, Math.max(range.min, value));
}
