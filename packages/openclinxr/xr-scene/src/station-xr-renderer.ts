import type { WebGLRenderer } from "three";

/**
 * Enable WebXR at full quality. XR renders on a server GPU and streams to the headset
 * (OpenCloudXR), so the projection layer gets no fixed foveation; three.js defaults it
 * to 1, maximum peripheral reduction. Framebuffer scale stays at three's native 1.
 */
export function enableStationXrAtFullQuality(renderer: Pick<WebGLRenderer, "xr">): void {
  renderer.xr.enabled = true;
  renderer.xr.setFoveation(0);
}
