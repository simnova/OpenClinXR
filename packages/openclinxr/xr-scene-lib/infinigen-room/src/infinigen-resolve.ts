/** Infinigen environment resolution (split from infinigen-station-environment.ts). */

import { INFINIGEN_ENVIRONMENT_ASSETS } from "@openclinxr/xr-runtime-state";

export function resolveInfinigenEnvironmentAsset(environmentId: string): string | null {
  const table = INFINIGEN_ENVIRONMENT_ASSETS as Readonly<Record<string, string>>;
  return table[environmentId] ?? null;
}
