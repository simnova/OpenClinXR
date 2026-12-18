/** A28 S2: gauss15 tap parity with the parity pipeline + render patch routing (mock renderer). */
import { PerspectiveCamera, Scene, type Vector2, type WebGLRenderer } from "three";
import { describe, expect, it } from "vitest";
import {
  RESOLVED_HAIR_XR_CONTRACT,
  acquireResolvedHairPass,
  disposeResolvedHairPass,
  ensureResolvedHairPass,
  releaseResolvedHairPass,
  resolvedHairGauss15Taps,
  resolvedHairPassInfo,
} from "./resolved-hair-pass.js";

describe("resolved hair gauss15 kernel", () => {
  it("taps are normalized and match the parity-pipeline geometry at scale 4", () => {
    const taps = resolvedHairGauss15Taps(4);
    const sum = taps.reduce((a, t) => a + t.w, 0);
    expect(sum).toBeCloseTo(1, 12);
    // Independent recomputation of the parity pipeline tap rule.
    const R = Math.ceil(0.75 * 4);
    let count = 0;
    let wsum = 0;
    for (let dy = -R; dy <= R; dy += 1) {
      for (let dx = -R; dx <= R; dx += 1) {
        const dn = Math.hypot(dx, dy) / 4;
        if (dn > 0.75) continue;
        count += 1;
        wsum += Math.exp(-0.5 * (dn / 0.37) ** 2);
      }
    }
    expect(taps.length).toBe(count);
    const centre = taps.find((t) => t.dx === 0 && t.dy === 0);
    expect(centre?.w).toBeCloseTo(1 / wsum, 12);
  });

  it("refuses unsupported scales", () => {
    expect(() => resolvedHairGauss15Taps(5)).toThrow(/scale/);
    expect(() => resolvedHairGauss15Taps(1)).toThrow(/scale/);
  });
});

function mockRenderer() {
  const calls: Scene[] = [];
  let target: unknown = null;
  const gl = {
    FRAMEBUFFER: 36160,
    FRAMEBUFFER_COMPLETE: 36053,
    NO_ERROR: 0,
    checkFramebufferStatus: () => 36053,
    getError: () => 0,
  };
  const renderer = {
    info: { render: { calls: 7, triangles: 12345 } },
    xr: { isPresenting: false },
    getRenderTarget: () => target,
    setRenderTarget: (t: unknown) => { target = t; },
    getDrawingBufferSize: (v: Vector2) => v.set(320, 250),
    getContext: () => gl,
    render: (scene: Scene) => { calls.push(scene); },
  } as unknown as WebGLRenderer & { render: (s: Scene, c: PerspectiveCamera) => void };
  return { renderer, calls, setTarget: (t: unknown) => { target = t; } };
}

describe("resolved pass render routing", () => {
  it("direct canvas render of the scene takes hi-res + kernel + screen route", () => {
    const { renderer, calls, setTarget } = mockRenderer();
    const scene = new Scene();
    const other = new Scene();
    const cam = new PerspectiveCamera();
    ensureResolvedHairPass(scene, renderer, 4);
    renderer.render(scene, cam);
    expect(calls.length).toBe(3);
    expect(calls[0]).toBe(scene);
    expect(calls[1]).not.toBe(scene);
    expect(calls[2]).not.toBe(calls[1]);
    const info = resolvedHairPassInfo(scene);
    expect(info?.frames).toBe(1);
    expect(info?.internalSize).toEqual([1280, 1000]);
    expect(info?.outputSize).toEqual([320, 250]);
    expect(info?.drawCalls).toBe(7);
    expect(info?.framebufferComplete).toBe(true);
    // Other scenes and explicit-target renders pass through untouched.
    renderer.render(other, cam);
    expect(calls.length).toBe(4);
    setTarget({});
    renderer.render(scene, cam);
    expect(calls.length).toBe(5);
    disposeResolvedHairPass(scene);
    expect(resolvedHairPassInfo(scene)).toBeNull();
  });

  it("refuses unsupported scale at install", () => {
    const { renderer } = mockRenderer();
    expect(() => ensureResolvedHairPass(new Scene(), renderer, 6)).toThrow(/scale/);
  });
});

describe("A29 resolved pass lifecycle (refcounted acquire/release)", () => {
  it("two holders share one pass; releasing one preserves the other; the last release restores renderer.render", () => {
    const { renderer, calls } = mockRenderer();
    const scene = new Scene();
    const cam = new PerspectiveCamera();
    const originalRender = renderer.render;
    acquireResolvedHairPass(scene, renderer, 4);
    acquireResolvedHairPass(scene, renderer, 4);
    expect(resolvedHairPassInfo(scene)?.refs).toBe(2);
    expect(renderer.render).not.toBe(originalRender);
    renderer.render(scene, cam);
    expect(calls.length).toBe(3);
    expect(resolvedHairPassInfo(scene)?.hiSamples).toBe(0);

    releaseResolvedHairPass(scene);
    expect(resolvedHairPassInfo(scene)?.refs).toBe(1);
    expect(renderer.render).not.toBe(originalRender);
    renderer.render(scene, cam);
    expect(calls.length).toBe(6);

    releaseResolvedHairPass(scene);
    expect(resolvedHairPassInfo(scene)).toBeNull();
    expect(renderer.render).toBe(originalRender);
    renderer.render(scene, cam);
    expect(calls.length).toBe(7);
  });

  it("refuses to replace a held pass with an incompatible scale", () => {
    const { renderer } = mockRenderer();
    const scene = new Scene();
    acquireResolvedHairPass(scene, renderer, 4);
    expect(() => acquireResolvedHairPass(scene, renderer, 2)).toThrow(/incompatible|held/);
    releaseResolvedHairPass(scene);
    expect(resolvedHairPassInfo(scene)).toBeNull();
    // After release, a different scale installs cleanly.
    acquireResolvedHairPass(scene, renderer, 2);
    expect(resolvedHairPassInfo(scene)?.scale).toBe(2);
    disposeResolvedHairPass(scene);
  });

  it("A30 S4: XR presenting frames bypass the unresolved pass (counted, passthrough)", () => {
    const { renderer, calls } = mockRenderer();
    const scene = new Scene();
    const cam = new PerspectiveCamera();
    ensureResolvedHairPass(scene, renderer, 4);
    (renderer.xr as { isPresenting: boolean }).isPresenting = true;
    renderer.render(scene, cam);
    // Passthrough: exactly one underlying call, no resolved frame counted.
    expect(calls.length).toBe(1);
    expect(calls[0]).toBe(scene);
    const info = resolvedHairPassInfo(scene);
    expect(info?.frames).toBe(0);
    expect(info?.xrPresentingBypassFrames).toBe(1);
    // The required per-eye contract is recorded, separately unresolved.
    expect(RESOLVED_HAIR_XR_CONTRACT.status).toBe("unresolved-presenting-bypass");
    expect(RESOLVED_HAIR_XR_CONTRACT.perEyeScale).toBe(4);
    expect(RESOLVED_HAIR_XR_CONTRACT.requirements.join(" ")).toMatch(/each actual XR eye/);
    expect(RESOLVED_HAIR_XR_CONTRACT.requirements.join(" ")).toMatch(/exactly once/);
    expect(RESOLVED_HAIR_XR_CONTRACT.requirements.join(" ")).toMatch(/XR-owned render target/);
    disposeResolvedHairPass(scene);
  });

  it("release without a pass is a no-op; ensure after dispose reinstalls", () => {
    const { renderer } = mockRenderer();
    const scene = new Scene();
    expect(() => releaseResolvedHairPass(scene)).not.toThrow();
    ensureResolvedHairPass(scene, renderer, 4);
    disposeResolvedHairPass(scene);
    expect(resolvedHairPassInfo(scene)).toBeNull();
    ensureResolvedHairPass(scene, renderer, 4);
    expect(resolvedHairPassInfo(scene)?.frames).toBe(0);
    disposeResolvedHairPass(scene);
  });
});
