import {
  createHumanoidBodyLodRuntime,
  readBodyLodQueryConfig,
  type BodyLodReadback,
} from "@xr-asset-loading-lib/body-lod";
import type { GeneratedHumanoidAnimationSlot } from "@openclinxr/xr-humanoid-animation";
import type { PerspectiveCamera, WebGLRenderer } from "three";

declare global {
  interface Window {
    __openClinXrBodyLod?: Record<string, BodyLodReadback>;
  }
}

let runtime: ReturnType<typeof createHumanoidBodyLodRuntime> | null = null;
let config: ReturnType<typeof readBodyLodQueryConfig> | null = null;

/** Per-frame body LOD selection. The live actor roots and registered runtime slots never change. */
export function updateBodyLodRuntime(
  slots: readonly GeneratedHumanoidAnimationSlot[],
  camera: PerspectiveCamera,
  renderer: WebGLRenderer,
): void {
  runtime ??= createHumanoidBodyLodRuntime();
  config ??= readBodyLodQueryConfig(window.location.search, navigator.userAgent);
  window.__openClinXrBodyLod = runtime.update({
    actors: slots,
    camera,
    presenting: renderer.xr.isPresenting,
    enabled: config.enabled,
    forceTier: config.forceTier,
    assets: config.assets,
  });
}
