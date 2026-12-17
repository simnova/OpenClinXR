/** Simulation invariants: settling, inextensibility under head motion, shell collision. */

import { Matrix4 } from "three";
import { describe, expect, it } from "vitest";
import type { StrandHairData } from "./strand-hair-file.js";
import { StrandHairSim } from "./strand-hair-sim.js";

const G = 6;
const P = 8;

function simData(): StrandHairData {
  const guides = new Float32Array(G * P * 4);
  for (let g = 0; g < G; g++) {
    const az = (g / G) * Math.PI * 2;
    const root: [number, number, number] = [0.09 * Math.sin(az), -0.02 + 0.05 * Math.cos(az), 0.09 * Math.cos(az)];
    for (let i = 0; i < P; i++) {
      const b = (g * P + i) * 4;
      guides[b] = root[0] * (1 + 0.02 * i) + 0.004 * i * Math.sin(az);
      guides[b + 1] = root[1] - 0.035 * i;
      guides[b + 2] = root[2] * (1 + 0.02 * i) + 0.004 * i * Math.cos(az);
      guides[b + 3] = i / (P - 1);
    }
  }
  return {
    guideCount: G,
    pointsPerGuide: P,
    childCount: 0,
    baseWidth: 0.0002,
    tipWidth: 0.3,
    clump: 0.35,
    frizz: 0.004,
    boundsMin: [-0.2, -0.4, -0.2],
    boundsMax: [0.2, 0.2, 0.2],
    guides,
    childG0: new Uint16Array(0),
    childG1: new Uint16Array(0),
    childG2: new Uint16Array(0),
    childW0: new Float32Array(0),
    childW1: new Float32Array(0),
    childSeed: new Uint32Array(0),
    childLengthScale: new Float32Array(0),
    childWidthScale: new Float32Array(0),
    lods: [],
    skull: {
      centre: [0, -0.02, 0],
      radii: [0.09, 0.11, 0.09],
      hairline: new Float32Array(16),
      tint: 0.5,
      shell: null,
    },
  };
}

function maxDisplacement(sim: StrandHairSim): number {
  const out = new Float32Array(G * P * 4);
  sim.writeHeadLocal(out);
  const rest = sim.restHeadLocal;
  let max = 0;
  for (let i = 0; i < G * P; i++) {
    const d = Math.hypot(
      (out[i * 4] as number) - (rest[i * 4] as number),
      (out[i * 4 + 1] as number) - (rest[i * 4 + 1] as number),
      (out[i * 4 + 2] as number) - (rest[i * 4 + 2] as number));
    if (d > max) max = d;
  }
  return max;
}

/** One 20-point guide of ~20 mm segments descending at x=50 mm, z=-10 mm past a transverse (x-axis) capsule. */
function shoulderGuideData(curved: boolean): StrandHairData {
  const p = 20;
  const guides = new Float32Array(p * 4);
  let y = 0.08;
  let z = -0.01;
  for (let i = 0; i < p; i++) {
    const b = i * 4;
    guides[b] = 0.05;
    guides[b + 1] = y;
    guides[b + 2] = z;
    guides[b + 3] = i / (p - 1);
    if (curved && i >= 14) {
      // Authored ~75 degree turn at point 14 toward -z (the side the guide
      // approaches on), still 20 mm segments.
      z -= 0.0193;
      y -= 0.0052;
    } else {
      y -= 0.02;
    }
  }
  return {
    guideCount: 1,
    pointsPerGuide: p,
    childCount: 0,
    baseWidth: 0.0002,
    tipWidth: 0.3,
    clump: 0.35,
    frizz: 0.004,
    boundsMin: [-0.2, -0.5, -0.2],
    boundsMax: [0.2, 0.2, 0.2],
    guides,
    childG0: new Uint16Array(0),
    childG1: new Uint16Array(0),
    childG2: new Uint16Array(0),
    childW0: new Float32Array(0),
    childW1: new Float32Array(0),
    childSeed: new Uint32Array(0),
    childLengthScale: new Float32Array(0),
    childWidthScale: new Float32Array(0),
    lods: [],
    skull: { centre: [0, 2, 0], radii: [0.09, 0.11, 0.09], hairline: new Float32Array(16), tint: 0.5, shell: null },
  };
}

function guideAnglesDeg(points: Float32Array, p: number): number[] {
  const angles: number[] = [];
  for (let i = 1; i < p - 1; i++) {
    const b = i * 4;
    const ax = (points[b] as number) - (points[b - 4] as number);
    const ay = (points[b + 1] as number) - (points[b - 3] as number);
    const az = (points[b + 2] as number) - (points[b - 2] as number);
    const bx = (points[b + 4] as number) - (points[b] as number);
    const by = (points[b + 5] as number) - (points[b + 1] as number);
    const bz = (points[b + 6] as number) - (points[b + 2] as number);
    const denom = Math.hypot(ax, ay, az) * Math.hypot(bx, by, bz);
    const cos = denom > 0 ? Math.max(-1, Math.min(1, (ax * bx + ay * by + az * bz) / denom)) : 1;
    angles.push((Math.acos(cos) * 180) / Math.PI);
  }
  return angles;
}

function segmentLengths(points: Float32Array, g: number, p: number): number[] {
  const out: number[] = [];
  for (let i = 1; i < p; i++) {
    const a = (g * p + i - 1) * 4;
    const b = (g * p + i) * 4;
    out.push(Math.hypot(
      (points[b] as number) - (points[a] as number),
      (points[b + 1] as number) - (points[a + 1] as number),
      (points[b + 2] as number) - (points[a + 2] as number)));
  }
  return out;
}

describe("StrandHairSim", () => {
  it("preload cancels static gravity sag on a synthetic groom", () => {
    const data = simData();
    const sim = new StrandHairSim(data, { wind: 0, gravity: true });
    const head = new Matrix4();
    for (let f = 0; f < 300; f++) sim.step(head, 1 / 90, f / 90);
    const out = new Float32Array(G * P * 4);
    sim.writeHeadLocal(out);
    let sum = 0;
    let max = 0;
    for (let g = 0; g < G; g++) {
      const k = (g * P + P - 1) * 4;
      const d = Math.hypot(
        (out[k] as number) - (data.guides[k] as number),
        (out[k + 1] as number) - (data.guides[k + 1] as number),
        (out[k + 2] as number) - (data.guides[k + 2] as number));
      sum += d;
      if (d > max) max = d;
    }
    expect(sum / G).toBeLessThanOrEqual(0.001);
    expect(max).toBeLessThanOrEqual(0.004);
  });

  it("straightening keeps rest sleek without moving tips", () => {
    const bendOf = (a: Float32Array): number => {
      let s = 0;
      let n = 0;
      for (let g = 0; g < G; g++) {
        for (let i = 2; i < P; i++) {
          const k = (g * P + i) * 4;
          const vx = (a[k] as number) - (a[k - 4] as number);
          const vy = (a[k + 1] as number) - (a[k - 3] as number);
          const vz = (a[k + 2] as number) - (a[k - 2] as number);
          const ux = (a[k - 4] as number) - (a[k - 8] as number);
          const uy = (a[k - 3] as number) - (a[k - 7] as number);
          const uz = (a[k - 2] as number) - (a[k - 6] as number);
          const c = (vx * ux + vy * uy + vz * uz)
            / (Math.hypot(vx, vy, vz) * Math.hypot(ux, uy, uz) || 1);
          s += Math.acos(Math.max(-1, Math.min(1, c))) * 57.3;
          n++;
        }
      }
      return s / n;
    };
    // Curly synthetic groom: mid-strand curl, root and tip fixed.
    const data = simData();
    for (let g = 0; g < G; g++) {
      for (let i = 1; i < P - 1; i++) {
        const b = (g * P + i) * 4;
        (data.guides[b] as number) += 0.01 * Math.sin(i * 1.5 + g * 1.1);
        (data.guides[b + 2] as number) += 0.01 * Math.cos(i * 1.2 + g * 0.7);
      }
    }
    const groomBend = bendOf(data.guides);
    expect(groomBend).toBeGreaterThan(10);
    const sim = new StrandHairSim(data, { wind: 0, gravity: true, preload: "straightened" });
    const head = new Matrix4();
    for (let f = 0; f < 300; f++) sim.step(head, 1 / 90, f / 90);
    const out = new Float32Array(G * P * 4);
    sim.writeHeadLocal(out);
    // Sleeker than the groom (no added frizz), tips still at the groom.
    expect(bendOf(out)).toBeLessThan(groomBend);
    let tipSum = 0;
    for (let g = 0; g < G; g++) {
      const k = (g * P + P - 1) * 4;
      tipSum += Math.hypot(
        (out[k] as number) - (data.guides[k] as number),
        (out[k + 1] as number) - (data.guides[k + 1] as number),
        (out[k + 2] as number) - (data.guides[k + 2] as number));
    }
    expect(tipSum / G).toBeLessThanOrEqual(0.001);
  });

  it("settles back to rest within 5 mm", () => {
    const sim = new StrandHairSim(simData(), { wind: 0, gravity: false });
    const head = new Matrix4();
    sim.step(head, 1 / 60, 0);
    const away = new Matrix4().makeTranslation(0.05, 0, 0);
    sim.step(away, 1 / 60, 1 / 60);
    expect(maxDisplacement(sim)).toBeGreaterThan(0.005);
    for (let f = 0; f < 600; f++) sim.step(head, 1 / 60, 0.1 + f / 60);
    expect(maxDisplacement(sim)).toBeLessThan(0.005);
  });

  it("holds segment lengths within 1 percent after a fast head turn", () => {
    const data = simData();
    const sim = new StrandHairSim(data, { wind: 0, gravity: false });
    const rest = new Float32Array(sim.restHeadLocal);
    const restLens: number[][] = [];
    for (let g = 0; g < G; g++) restLens.push(segmentLengths(rest, g, P));
    const head = new Matrix4();
    sim.step(head, 1 / 60, 0);
    for (let f = 1; f <= 18; f++) {
      const yaw = (Math.PI / 2) * (f / 18);
      sim.step(new Matrix4().makeRotationY(yaw), 1 / 60, f / 60);
    }
    const out = new Float32Array(G * P * 4);
    sim.writeHeadLocal(out);
    for (let g = 0; g < G; g++) {
      const lens = segmentLengths(out, g, P);
      const ref = restLens[g] as number[];
      for (let i = 0; i < lens.length; i++) {
        const rel = Math.abs((lens[i] as number) - (ref[i] as number)) / (ref[i] as number);
        expect(rel).toBeLessThan(0.01);
      }
    }
  });

  it("never throws hair sideways when the head snaps round between frames", () => {
    const sim = new StrandHairSim(simData(), { gravity: false, wind: 0 });
    const m = new Matrix4();
    let worst = 0;
    for (let f = 0; f < 60; f++) {
      sim.step(m.makeRotationY(f % 20 < 10 ? 0 : 1.2), 0.05, f * 0.05);
      worst = Math.max(worst, maxDisplacement(sim));
    }
    // Strands are 25 cm long.
    expect(worst).toBeLessThan(0.08);
  });

  it("swings no further on slow frames than on fast ones", () => {
    const swing = (fps: number): number => {
      const sim = new StrandHairSim(simData(), { gravity: false, wind: 0 });
      const m = new Matrix4();
      let worst = 0;
      for (let f = 0; f <= fps; f++) {
        sim.step(m.makeRotationY(0.5 * Math.sin((f / fps) * Math.PI * 2)), 1 / fps, f / fps);
        worst = Math.max(worst, maxDisplacement(sim));
      }
      return worst;
    };
    expect(swing(10)).toBeLessThan(swing(60) * 1.1);
  });

  it("rides along when an animation jump moves the head 10 cm in one frame", () => {
    const sim = new StrandHairSim(simData(), { gravity: false, wind: 0 });
    let worst = 0;
    for (let f = 0; f < 60; f++) {
      sim.step(new Matrix4().makeTranslation(f < 20 ? 0 : 0.1, 0, 0), 1 / 60, f / 60);
      worst = Math.max(worst, maxDisplacement(sim));
    }
    expect(worst).toBeLessThan(0.03);
  });

  it("keeps every point outside the head shell", () => {
    const sim = new StrandHairSim(simData(), { wind: 0, gravity: false });
    sim.step(new Matrix4(), 1 / 60, 0);
    for (let f = 1; f <= 30; f++) {
      const yaw = Math.PI * (f / 30);
      const pitch = 0.4 * Math.sin(f * 0.7);
      const head = new Matrix4().makeRotationY(yaw).multiply(new Matrix4().makeRotationX(pitch));
      sim.step(head, 1 / 60, f / 60);
    }
    const out = new Float32Array(G * P * 4);
    sim.writeHeadLocal(out);
    const [cx, cy, cz] = sim.headCentre;
    const [rx, ry, rz] = sim.headRadii;
    let penetration = 0;
    for (let i = 0; i < G * P; i++) {
      const el = Math.hypot(
        (((out[i * 4] as number) - (cx as number)) / (rx as number)),
        (((out[i * 4 + 1] as number) - (cy as number)) / (ry as number)),
        (((out[i * 4 + 2] as number) - (cz as number)) / (rz as number)));
      if (el < 1) penetration = Math.max(penetration, (1 - el) * Math.min(rx as number, ry as number, rz as number));
    }
    expect(penetration).toBeLessThan(0.001);
  });

  it("projects free guide points out of a body capsule", () => {
    const sim = new StrandHairSim(simData(), { wind: 0, gravity: false });
    const head = new Matrix4();
    const capsule = new Float32Array([0, -0.4, 0.09, 0, 0.02, 0.09, 0.03]);
    for (let f = 0; f < 30; f++) sim.step(head, 1 / 60, f / 60, capsule);
    const out = new Float32Array(G * P * 4);
    sim.writeHeadLocal(out);
    for (let i = 1; i < P; i++) {
      const b = i * 4;
      const radial = Math.hypot(out[b] as number, (out[b + 2] as number) - 0.09);
      expect(radial).toBeGreaterThanOrEqual(0.029);
    }
  });

  it("does not fold a straight guide back on itself at a transverse shoulder capsule", () => {
    const p = 20;
    // Transverse shoulder: axis along x at y=-260 mm, radius 75 mm, so the
    // descending guide (z=-10 mm) runs through the capsule like long hair
    // through the fitted clavicle capsule.
    const capsule = new Float32Array([-0.15, -0.26, 0, 0.15, -0.26, 0, 0.075]);
    const runGuide = (isCurved: boolean, withCapsule: boolean): Float32Array => {
      const sim = new StrandHairSim(shoulderGuideData(isCurved), { wind: 0, gravity: false, preload: "none" });
      const head = new Matrix4();
      for (let f = 0; f < 60; f++) sim.step(head, 0.05, f * 0.05, withCapsule ? capsule : undefined, 90);
      const out = new Float32Array(p * 4);
      sim.writeHeadLocal(out);
      return out;
    };
    // Straight guide against the capsule: drapes around it, never reverses.
    const straight = runGuide(false, true);
    const straightAngles = guideAnglesDeg(straight, p);
    expect(Math.max(...straightAngles)).toBeLessThanOrEqual(90);
    for (let i = 1; i < p; i++) {
      const b = i * 4;
      // Outside the capsule (axis y=-260 mm, radius 75 mm) at the same x.
      const clearance = Math.hypot((straight[b + 1] as number) + 0.26, straight[b + 2] as number) - 0.075;
      expect(clearance).toBeGreaterThanOrEqual(-0.001);
    }
    // Tip has travelled down past the capsule top instead of folding up.
    expect(straight[(p - 1) * 4 + 1] as number).toBeLessThan(-0.185);
    // No-contact control: the straight guide stays straight.
    const free = runGuide(false, false);
    expect(Math.max(...guideAnglesDeg(free, p))).toBeLessThan(2);
    // Curved rest guide: the authored ~75 degree turn is allowed (rest turn
    // plus slack, not smoothed to the straight cap) and the guide still
    // drapes down the back of the capsule without folding.
    const curved = runGuide(true, true);
    const curvedAngles = guideAnglesDeg(curved, p);
    expect(Math.max(...curvedAngles)).toBeGreaterThanOrEqual(70);
    expect(Math.max(...curvedAngles)).toBeLessThanOrEqual(100);
    expect(curved[(p - 1) * 4 + 2] as number).toBeLessThan(-0.05);
    expect(curved[(p - 1) * 4 + 1] as number).toBeLessThan(-0.185);
  });

  it("reset restores the posed rest shape", () => {
    const sim = new StrandHairSim(simData(), { wind: 0, gravity: false });
    const head = new Matrix4().makeTranslation(0.1, 0.2, 0.3);
    sim.step(head, 1 / 60, 0);
    sim.step(new Matrix4().makeTranslation(0.5, 0, 0), 1 / 60, 1 / 60);
    sim.step(head, 0, 1 / 60);
    sim.reset();
    expect(maxDisplacement(sim)).toBeLessThan(1e-9);
  });

  it("fits the head sphere from roots with no skull chunk", () => {
    const centre: [number, number, number] = [0.01, -0.02, 0.03];
    const radius = 0.09;
    const g = 8;
    const p = 6;
    const guides = new Float32Array(g * p * 4);
    for (let guide = 0; guide < g; guide++) {
      const az = (guide / g) * Math.PI * 2;
      const root: [number, number, number] = [
        centre[0] + radius * Math.sin(az) * 0.8,
        centre[1] + radius * Math.cos(az * 2) * 0.6,
        centre[2] + radius * Math.cos(az) * 0.8,
      ];
      // Project the root back onto the sphere so the fit has no residual.
      const off: [number, number, number] = [root[0] - centre[0], root[1] - centre[1], root[2] - centre[2]];
      const len = Math.hypot(off[0], off[1], off[2]);
      const on: [number, number, number] = [
        centre[0] + (off[0] / len) * radius,
        centre[1] + (off[1] / len) * radius,
        centre[2] + (off[2] / len) * radius,
      ];
      for (let i = 0; i < p; i++) {
        const b = (guide * p + i) * 4;
        guides[b] = on[0] + (off[0] / len) * 0.02 * i;
        guides[b + 1] = on[1] + (off[1] / len) * 0.02 * i - 0.015 * i;
        guides[b + 2] = on[2] + (off[2] / len) * 0.02 * i;
        guides[b + 3] = i / (p - 1);
      }
    }
    const data: StrandHairData = {
      guideCount: g,
      pointsPerGuide: p,
      childCount: 0,
      baseWidth: 0.0002,
      tipWidth: 0.3,
      clump: 0.35,
      frizz: 0.004,
      boundsMin: [-0.2, -0.4, -0.2],
      boundsMax: [0.2, 0.2, 0.2],
      guides,
      childG0: new Uint16Array(0),
      childG1: new Uint16Array(0),
      childG2: new Uint16Array(0),
      childW0: new Float32Array(0),
      childW1: new Float32Array(0),
      childSeed: new Uint32Array(0),
      childLengthScale: new Float32Array(0),
    childWidthScale: new Float32Array(0),
      lods: [],
      skull: null,
    };
    const sim = new StrandHairSim(data, { wind: 0, gravity: false });
    for (let k = 0; k < 3; k++) {
      expect(Math.abs(sim.headCentre[k] as number - (centre[k] as number))).toBeLessThan(1e-6);
      expect(Math.abs((sim.headRadii[k] as number) - radius * 0.98)).toBeLessThan(1e-6);
    }
  });

  it("publishes the full finite groom from a reduced solver topology", () => {
    const data = simData();
    const sim = new StrandHairSim(data, {
      wind: 0,
      gravity: false,
      preload: "none",
      maxSimGuides: 2,
      maxSimPoints: 4,
    });
    const identity = new Matrix4();
    sim.step(identity, 1 / 60, 0);
    sim.step(new Matrix4().makeRotationY(0.35), 1 / 60, 1 / 60, undefined, 90);
    const out = new Float32Array(G * P * 4);
    sim.writeHeadLocal(out);
    expect(sim.guideCount).toBe(G);
    expect(sim.pointsPerGuide).toBe(P);
    expect(out).toHaveLength(G * P * 4);
    expect(Array.from(out).every(Number.isFinite)).toBe(true);
    for (let guide = 0; guide < G; guide++) {
      const root = guide * P * 4;
      expect(out[root]).toBeCloseTo(data.guides[root] as number, 6);
      expect(out[root + 1]).toBeCloseTo(data.guides[root + 1] as number, 6);
      expect(out[root + 2]).toBeCloseTo(data.guides[root + 2] as number, 6);
    }
    const tip = (P - 1) * 4;
    expect(Math.hypot(
      (out[tip] as number) - (data.guides[tip] as number),
      (out[tip + 1] as number) - (data.guides[tip + 1] as number),
      (out[tip + 2] as number) - (data.guides[tip + 2] as number),
    )).toBeGreaterThan(0.001);
  });

  it("reconstructs an unsimulated guide from its nearest selected root", () => {
    const data = simData();
    const sim = new StrandHairSim(data, {
      wind: 0,
      gravity: false,
      preload: "none",
      maxSimGuides: 2,
      maxSimPoints: 4,
    });
    sim.step(new Matrix4(), 1 / 60, 0);
    sim.step(new Matrix4().makeRotationY(0.4), 1 / 60, 1 / 60, undefined, 90);
    const out = new Float32Array(G * P * 4);
    sim.writeHeadLocal(out);
    // Guide 1's root is nearer selected guide 0 than selected guide 5.
    for (const pointIndex of [2, 5, 7]) {
      const selected = pointIndex * 4;
      const reconstructed = (P + pointIndex) * 4;
      for (let axis = 0; axis < 3; axis++) {
        const selectedDelta = (out[selected + axis] as number) - (data.guides[selected + axis] as number);
        const reconstructedDelta = (out[reconstructed + axis] as number)
          - (data.guides[reconstructed + axis] as number);
        expect(reconstructedDelta).toBeCloseTo(selectedDelta, 6);
      }
    }
  });

  // Parted-hair fixtures: three straight guides, the middle one omitted from the
  // solver (maxSimGuides 2 selects guides 0 and 2). Roots sit a few mm apart while
  // tips land on opposite sides of the head, so nearest-root and shape-aware
  // ownership disagree whenever the omitted guide follows the farther root.
  const partedData = (curves: { root: [number, number, number]; tip: [number, number, number] }[]): StrandHairData => {
    const p = 8;
    const guides = new Float32Array(curves.length * p * 4);
    curves.forEach((curve, g) => {
      for (let i = 0; i < p; i++) {
        const b = (g * p + i) * 4;
        const f = i / (p - 1);
        guides[b] = curve.root[0] + (curve.tip[0] - curve.root[0]) * f;
        guides[b + 1] = curve.root[1] + (curve.tip[1] - curve.root[1]) * f;
        guides[b + 2] = curve.root[2] + (curve.tip[2] - curve.root[2]) * f;
        guides[b + 3] = f;
      }
    });
    return {
      guideCount: curves.length,
      pointsPerGuide: p,
      childCount: 0,
      baseWidth: 0.0002,
      tipWidth: 0.3,
      clump: 0.35,
      frizz: 0.004,
      boundsMin: [-0.2, -0.4, -0.2],
      boundsMax: [0.2, 0.2, 0.2],
      guides,
      childG0: new Uint16Array(0),
      childG1: new Uint16Array(0),
      childG2: new Uint16Array(0),
      childW0: new Float32Array(0),
      childW1: new Float32Array(0),
      childSeed: new Uint32Array(0),
      childLengthScale: new Float32Array(0),
      childWidthScale: new Float32Array(0),
      lods: [],
      skull: { centre: [0, -0.02, 0], radii: [0.05, 0.06, 0.05], hairline: new Float32Array(16), tint: 0.5, shell: null },
    };
  };

  const partedDeltas = (data: StrandHairData): ((guide: number, point: number) => [number, number, number]) => {
    const sim = new StrandHairSim(data, {
      wind: 0,
      gravity: false,
      preload: "none",
      maxSimGuides: 2,
      maxSimPoints: data.pointsPerGuide,
    });
    sim.step(new Matrix4(), 1 / 60, 0);
    sim.step(new Matrix4().makeRotationY(0.4), 1 / 60, 1 / 60, undefined, 90);
    const out = new Float32Array(data.guideCount * data.pointsPerGuide * 4);
    sim.writeHeadLocal(out);
    return (guide, point) => {
      const b = (guide * data.pointsPerGuide + point) * 4;
      return [
        (out[b] as number) - (data.guides[b] as number),
        (out[b + 1] as number) - (data.guides[b + 1] as number),
        (out[b + 2] as number) - (data.guides[b + 2] as number),
      ];
    };
  };

  const expectDeltaClose = (
    a: [number, number, number],
    b: [number, number, number],
  ): void => {
    for (let axis = 0; axis < 3; axis++) expect(Math.abs((a[axis] as number) - (b[axis] as number))).toBeLessThan(1e-6);
  };

  it("gives an omitted guide the motion of the selected guide it grows with, not the nearest root", () => {
    // Omitted guide 1's root is 3 mm from selected guide 0 and 5 mm from selected
    // guide 2, but it grows with guide 2 (opposite side of the head from guide 0).
    const data = partedData([
      { root: [-0.003, 0.08, 0], tip: [0.14, -0.16, 0] },
      { root: [0, 0.08, 0], tip: [-0.14, -0.16, 0] },
      { root: [0.005, 0.08, 0], tip: [-0.145, -0.16, 0] },
    ]);
    const delta = partedDeltas(data);
    for (const point of [5, 7]) {
      expectDeltaClose(delta(1, point), delta(2, point));
      const [dx, dy, dz] = delta(1, point);
      const [ax, ay, az] = delta(0, point);
      expect(Math.hypot(dx - ax, dy - ay, dz - az)).toBeGreaterThan(0.002);
    }
  });

  it("gives an omitted guide the motion of its nearest selected root when they grow the same way", () => {
    const data = partedData([
      { root: [-0.003, 0.08, 0], tip: [0.14, -0.16, 0] },
      { root: [0, 0.08, 0], tip: [0.145, -0.16, 0] },
      { root: [0.005, 0.08, 0], tip: [-0.14, -0.16, 0] },
    ]);
    const delta = partedDeltas(data);
    for (const point of [5, 7]) expectDeltaClose(delta(1, point), delta(0, point));
  });

  it("keeps a selected guide's own motion when selected roots coincide", () => {
    const data = partedData([
      { root: [0, 0.08, 0], tip: [0.14, -0.16, 0] },
      { root: [0.002, 0.08, 0], tip: [-0.14, -0.16, 0] },
      { root: [0, 0.08, 0], tip: [-0.145, -0.16, 0] },
    ]);
    const delta = partedDeltas(data);
    // Selected guide 2 owns itself even though its root coincides with guide 0:
    // after the head turn its tip displacement is its own, not guide 0's.
    const [bx, by, bz] = delta(2, 7);
    const [ax, ay, az] = delta(0, 7);
    expect(Math.hypot(bx - ax, by - ay, bz - az)).toBeGreaterThan(0.002);
    expectDeltaClose(delta(1, 7), delta(2, 7));
  });

  it("supports lower fixed substep rates without non-finite output", () => {
    const run = (substepHz: number): Float32Array => {
      const sim = new StrandHairSim(simData(), {
        wind: 0,
        gravity: false,
        preload: "none",
        maxSimGuides: 3,
        maxSimPoints: 5,
      });
      sim.step(new Matrix4(), 1 / 60, 0, undefined, substepHz);
      sim.step(new Matrix4().makeRotationY(0.25), 1 / 60, 1 / 60, undefined, substepHz);
      const out = new Float32Array(G * P * 4);
      sim.writeHeadLocal(out);
      return out;
    };
    const at60 = run(60);
    const at180 = run(180);
    expect(Array.from(at60).every(Number.isFinite)).toBe(true);
    expect(Array.from(at180).every(Number.isFinite)).toBe(true);
    expect(Array.from(at60)).not.toEqual(Array.from(at180));
  });

  it("starts sparse cadence from the captured gravity equilibrium", () => {
    const data = simData();
    const run = (settledStart: boolean): { first: number; worst: number } => {
      const sim = new StrandHairSim(data, {
        wind: 0,
        gravity: true,
        preload: "root-preserving",
        maxSimGuides: 3,
        maxSimPoints: 5,
        settledStart,
      });
      const out = new Float32Array(G * P * 4);
      let first = 0;
      let worst = 0;
      // Equivalent to publishing every third 90 Hz display frame at a 60 Hz substep rate.
      for (let frame = 0; frame < 12; frame++) {
        sim.step(new Matrix4(), 1 / 30, frame / 30, undefined, 60);
        sim.writeHeadLocal(out);
        let maxTip = 0;
        for (let guide = 0; guide < G; guide++) {
          const tip = (guide * P + P - 1) * 4;
          maxTip = Math.max(maxTip, Math.hypot(
            (out[tip] as number) - (data.guides[tip] as number),
            (out[tip + 1] as number) - (data.guides[tip + 1] as number),
            (out[tip + 2] as number) - (data.guides[tip + 2] as number),
          ));
        }
        if (frame === 0) first = maxTip;
        worst = Math.max(worst, maxTip);
      }
      return { first, worst };
    };
    const settled = run(true);
    const raw = run(false);
    expect(settled.first).toBeLessThan(0.0025);
    expect(settled.worst).toBeLessThan(raw.worst);
    expect(settled.worst).toBeLessThan(0.004);
  });

  it("bench: logs one 60 Hz step with 600 guides of 32 points", () => {
    const g = 600;
    const p = 32;
    const guides = new Float32Array(g * p * 4);
    for (let guide = 0; guide < g; guide++) {
      const az = (guide / g) * Math.PI * 2;
      const root: [number, number, number] = [0.09 * Math.sin(az), -0.02 + 0.05 * Math.cos(az), 0.09 * Math.cos(az)];
      for (let i = 0; i < p; i++) {
        const b = (guide * p + i) * 4;
        guides[b] = root[0] * (1 + 0.02 * i);
        guides[b + 1] = root[1] - 0.008 * i;
        guides[b + 2] = root[2] * (1 + 0.02 * i);
        guides[b + 3] = i / (p - 1);
      }
    }
    const data: StrandHairData = {
      guideCount: g,
      pointsPerGuide: p,
      childCount: 0,
      baseWidth: 0.0002,
      tipWidth: 0.3,
      clump: 0.35,
      frizz: 0.004,
      boundsMin: [-0.2, -0.6, -0.2],
      boundsMax: [0.2, 0.2, 0.2],
      guides,
      childG0: new Uint16Array(0),
      childG1: new Uint16Array(0),
      childG2: new Uint16Array(0),
      childW0: new Float32Array(0),
      childW1: new Float32Array(0),
      childSeed: new Uint32Array(0),
      childLengthScale: new Float32Array(0),
    childWidthScale: new Float32Array(0),
      lods: [],
      skull: {
        centre: [0, -0.02, 0],
        radii: [0.09, 0.11, 0.09],
        hairline: new Float32Array(16),
        tint: 0.5,
        shell: null,
      },
    };
    // This benchmark times step(), not the one-time preload calibration.
    const sim = new StrandHairSim(data, { wind: 0.5, gravity: true, preload: "none" });
    const head = new Matrix4();
    sim.step(head, 1 / 60, 0);
    const t0 = performance.now();
    sim.step(head, 1 / 60, 1 / 60);
    const ms = performance.now() - t0;
    console.log(`strand-hair bench: 600 guides x 32 points took ${ms.toFixed(2)} ms for one 60 Hz step`);
  });
});
