/** Plain character order, the same on every machine whatever its language settings. */
export function compareCodeUnits(left = "", right = ""): number {
  return Number(left > right) - Number(left < right);
}
