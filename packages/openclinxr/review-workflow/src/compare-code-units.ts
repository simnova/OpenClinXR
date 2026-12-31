// Missing fields precede explicit empty strings, which can render differently.
export function compareCodeUnits(left: string | undefined, right: string | undefined): number {
  if (left === undefined || right === undefined) {
    return Number(left !== undefined) - Number(right !== undefined);
  }
  return Number(left > right) - Number(left < right);
}
