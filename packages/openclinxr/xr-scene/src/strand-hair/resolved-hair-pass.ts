/**
 * A28 S2: physically resolved subpixel coverage for the opt-in advanced
 * encounter path. The actual runtime scene is rendered at `scale`x linear
 * resolution into a half-float target (true projected strand diameters, no
 * width boost, no stochastic occupancy), Gaussian-resolved in LINEAR space
 * with the same 1.5px kernel as the parity SSAA pipe (sigma 0.37, cutoff
 * 0.75 native px — duplicated here so strand-hair never imports parity/),
 * then tone mapped exactly once by the screen quad on the canvas.
 *
 * Integration patches `renderer.render` once per (scene, renderer): direct
 * canvas renders of THIS scene take the resolved route; renders into an
 * explicit target (captures, shadow/transmission internals), XR presenting,
 * and other scenes pass through untouched. Framebuffer incompleteness
 * disables the pass permanently (fail-visible in diagnostics, normal
 * rendering continues) rather than drawing a black quad.
 */

import {
  HalfFloatType,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  NoBlending,
  OrthographicCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Vector2,
  WebGLRenderTarget,
  type Camera,
  type WebGLRenderer,
} from "three";

export type ResolvedHairFrameInfo = {
  scale: number;
  internalSize: [number, number];
  outputSize: [number, number];
  drawCalls: number;
  triangles: number;
  framebufferComplete: boolean | null;
  glError: number | null;
  frames: number;
  disabledReason: string | null;
};

export type ResolvedHairPassState = {
  info: ResolvedHairFrameInfo;
};

function gauss15Taps(scale: number): Array<{ dx: number; dy: number; w: number }> {
  const SIGMA = 0.37;
  const CUTOFF = 0.75;
  const R = Math.ceil(CUTOFF * scale);
  const taps: Array<{ dx: number; dy: number; w: number }> = [];
  let wSum = 0;
  for (let dy = -R; dy <= R; dy += 1) {
    for (let dx = -R; dx <= R; dx += 1) {
      const dn = Math.hypot(dx, dy) / scale;
      if (dn > CUTOFF) continue;
      const w = Math.exp(-0.5 * (dn / SIGMA) * (dn / SIGMA));
      taps.push({ dx, dy, w });
      wSum += w;
    }
  }
  if (taps.length === 0 || !(wSum > 0)) throw new Error("resolved hair: gauss15 built zero taps — refusing");
  return taps.map((t) => ({ ...t, w: t.w / wSum }));
}

/** Normalized gauss15 tap list (exported for regression tests). */
export function resolvedHairGauss15Taps(scale: number): Array<{ dx: number; dy: number; w: number }> {
  if (scale !== 2 && scale !== 3 && scale !== 4) {
    throw new Error(`resolved hair: scale=${String(scale)} refused (need 2, 3 or 4) — refusing`);
  }
  return gauss15Taps(scale);
}

type PassInner = {
  scene: Scene;
  scale: number;
  renderer: WebGLRenderer;
  originalRender: WebGLRenderer["render"];
  patched: boolean;
  inPass: boolean;
  disabled: boolean;
  hiRT: WebGLRenderTarget | null;
  linRT: WebGLRenderTarget | null;
  hiW: number; hiH: number; outW: number; outH: number;
  kernelScene: Scene | null;
  kernelCam: OrthographicCamera | null;
  kernelMat: ShaderMaterial | null;
  screenScene: Scene | null;
  screenCam: OrthographicCamera | null;
  screenMat: MeshBasicMaterial | null;
  info: ResolvedHairFrameInfo;
};

const passes = new WeakMap<Scene, PassInner>();
const tmpSize = new Vector2();

function buildKernel(pass: PassInner, outW: number, outH: number): void {
  const taps = gauss15Taps(pass.scale);
  const acc = taps
    .map((t) => `    acc += ${(t.w).toPrecision(8)} * texture2D( tSrc, vUv + uTexel * vec2( ${t.dx}.0, ${t.dy}.0 ) ).rgb;`)
    .join("\n");
  const mat = new ShaderMaterial({
    uniforms: {
      tSrc: { value: pass.hiRT?.texture ?? null },
      uTexel: { value: new Vector2(1 / (outW * pass.scale), 1 / (outH * pass.scale)) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tSrc;
      uniform vec2 uTexel;
      varying vec2 vUv;
      void main() {
        vec3 acc = vec3( 0.0 );
${acc}
        gl_FragColor = vec4( acc, 1.0 );
      }`,
    blending: NoBlending,
    depthTest: false,
    depthWrite: false,
  });
  const quadScene = new Scene();
  const quad = new Mesh(new PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  quadScene.add(quad);
  pass.kernelScene = quadScene;
  pass.kernelCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  pass.kernelMat = mat;
}

function ensureTargets(pass: PassInner, outW: number, outH: number): void {
  const hiW = outW * pass.scale;
  const hiH = outH * pass.scale;
  if (pass.hiRT && pass.hiW === hiW && pass.hiH === hiH && pass.outW === outW && pass.outH === outH) return;
  pass.hiRT?.dispose();
  pass.linRT?.dispose();
  pass.kernelMat?.dispose();
  pass.screenMat?.dispose();
  pass.hiRT = new WebGLRenderTarget(hiW, hiH, { type: HalfFloatType });
  pass.hiRT.texture.minFilter = LinearFilter;
  pass.hiRT.texture.magFilter = LinearFilter;
  pass.linRT = new WebGLRenderTarget(outW, outH, { type: HalfFloatType });
  buildKernel(pass, outW, outH);
  pass.screenMat = new MeshBasicMaterial({ map: pass.linRT.texture });
  pass.screenScene = new Scene();
  const quad = new Mesh(new PlaneGeometry(2, 2), pass.screenMat);
  quad.frustumCulled = false;
  pass.screenScene.add(quad);
  pass.screenCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  pass.hiW = hiW; pass.hiH = hiH; pass.outW = outW; pass.outH = outH;
  pass.info.internalSize = [hiW, hiH];
  pass.info.outputSize = [outW, outH];
}

/** Install (or return) the resolved pass for this scene+renderer. Idempotent. */
export function ensureResolvedHairPass(scene: Scene, renderer: WebGLRenderer, scale: number): ResolvedHairPassState {
  if (scale !== 2 && scale !== 3 && scale !== 4) {
    throw new Error(`resolved hair: scale=${String(scale)} refused (need 2, 3 or 4) — refusing`);
  }
  let pass = passes.get(scene);
  if (pass && pass.renderer === renderer && pass.scale === scale) return pass;
  if (pass) disposeResolvedHairPass(scene);
  pass = {
    scene, scale, renderer,
    originalRender: renderer.render.bind(renderer),
    patched: false, inPass: false, disabled: false,
    hiRT: null, linRT: null, hiW: 0, hiH: 0, outW: 0, outH: 0,
    kernelScene: null, kernelCam: null, kernelMat: null,
    screenScene: null, screenCam: null, screenMat: null,
    info: {
      scale, internalSize: [0, 0], outputSize: [0, 0], drawCalls: 0, triangles: 0,
      framebufferComplete: null, glError: null, frames: 0, disabledReason: null,
    },
  };
  passes.set(scene, pass);
  const state = pass;
  const patched = function (this: WebGLRenderer, sceneArg: Scene, cameraArg: Camera, ...rest: unknown[]) {
    const r = renderer;
    const passthrough = (): void => {
      (state.originalRender as (...a: unknown[]) => void).call(r, sceneArg, cameraArg, ...rest);
    };
    if (
      sceneArg !== state.scene || state.inPass || state.disabled
      || r.getRenderTarget() !== null || r.xr?.isPresenting === true
    ) {
      passthrough();
      return;
    }
    r.getDrawingBufferSize(tmpSize);
    const outW = Math.floor(tmpSize.x);
    const outH = Math.floor(tmpSize.y);
    if (outW < 2 || outH < 2) { passthrough(); return; }
    state.inPass = true;
    try {
      ensureTargets(state, outW, outH);
      const gl = r.getContext();
      r.setRenderTarget(state.hiRT);
      const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      state.info.framebufferComplete = complete;
      if (!complete) {
        state.disabled = true;
        state.info.disabledReason = "hi-res framebuffer incomplete — resolved pass disabled, native rendering continues";
        r.setRenderTarget(null);
        state.inPass = false;
        passthrough();
        return;
      }
      (state.originalRender as (...a: unknown[]) => void).call(r, sceneArg, cameraArg, ...rest);
      state.info.drawCalls = r.info.render.calls;
      state.info.triangles = r.info.render.triangles;
      const err = gl.getError();
      state.info.glError = err === gl.NO_ERROR ? null : err;
      r.setRenderTarget(state.linRT);
      (state.originalRender as (...a: unknown[]) => void).call(r, state.kernelScene, state.kernelCam);
      r.setRenderTarget(null);
      (state.originalRender as (...a: unknown[]) => void).call(r, state.screenScene, state.screenCam);
      state.info.frames += 1;
    } finally {
      state.inPass = false;
      if (r.getRenderTarget() !== null) r.setRenderTarget(null);
    }
  };
  (renderer as { render: unknown }).render = patched;
  state.patched = true;
  return state;
}

/** Last-frame info for a scene's resolved pass, or null when none is installed. */
export function resolvedHairPassInfo(scene: Scene): ResolvedHairFrameInfo | null {
  const pass = passes.get(scene);
  return pass ? { ...pass.info, internalSize: [...pass.info.internalSize] as [number, number], outputSize: [...pass.info.outputSize] as [number, number] } : null;
}

export function disposeResolvedHairPass(scene: Scene): void {
  const pass = passes.get(scene);
  if (!pass) return;
  passes.delete(scene);
  if (pass.patched) (pass.renderer as { render: unknown }).render = pass.originalRender;
  pass.hiRT?.dispose();
  pass.linRT?.dispose();
  pass.kernelMat?.dispose();
  pass.screenMat?.dispose();
}
