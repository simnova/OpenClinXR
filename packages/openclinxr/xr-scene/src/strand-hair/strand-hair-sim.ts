/** CPU port of hair.metal `hair_simulate`: Verlet guides with shape matching and shell collision. */

import { Matrix4 } from "three";
import type { StrandHairData } from "./strand-hair-file.js";
import { fitSphere } from "./strand-hair-file.js";

const SUBSTEP = 1 / 180;
const KEEP = 0.985;
const FTL = 0.9;
const GRAVITY = 9.81;
const STIFF_ROOT = 0.2;
const STIFF_TIP = 0.005;
const WIND_FREQ = 1.7;
/** A point may leave its groomed place by this share of its distance along the strand (about 14 degrees). */
const SWING = 0.25;
/** Head speed (m/s) the hair reacts to; a faster move is an animation jump and carries the hair along. */
const MAX_HEAD_SPEED = 1;
/** Gravity pre-load: settle iterations, frames per iteration, and upright falloff. */
const PRELOAD_ITERS = 4;
const PRELOAD_FRAMES = 250;
/** Exactly 3 s at the 180 Hz internal substep, matching the A-gate baseline. */
const ROOT_CAPTURE_FRAMES = 270;
const PRELOAD_FALLOFF = 12;
const PRELOAD_CAP = 0.05;
/**
 * Sleek-hang straightening (hw3b): Laplacian passes over the groom with root
 * and tip fixed, applied to the shape-matching reference when gravity is on.
 * Two passes drop rest curl to main's sagged straightness (peds 8.03->6.39,
 * nurse 6.93->5.60 deg) while tips stay at the groom, so tip sag stays small
 * and the outline stops reading frizzy. Pinned roots and tips never move.
 */
const STRAIGHT_PASSES = 2;
/** Preload smoothing passes (tip and pinned preserved); trims residual max. */
const PRELOAD_SMOOTH = 3;
/** Fraction of tangential Verlet velocity retained while resting on the body. */
const CONTACT_KEEP = 0.12;
/**
 * Contact-local bending limit (A4): a free segment next to body contact may
 * turn at most this far from its incoming solved direction, or the baked
 * rest turn plus slack where that is larger. Capsule expulsion alone can
 * flip a segment back over the previous one (the long-hair accordion fold);
 * the limit is applied only on the contact path, never as global smoothing.
 */
const BEND_MAX_DEG = 60;
const BEND_REST_SLACK_DEG = 15;
const BEND_MAX_ITERS = 2;

export type StrandHairSimOptions = {
  wind?: number;
  gravity?: boolean;
  /** Maximum guides solved by the CPU. The published groom remains full resolution. */
  maxSimGuides?: number;
  /** Maximum control points solved per guide. Roots and tips are always retained. */
  maxSimPoints?: number;
  /** Test/control escape hatch; production preload starts from its captured equilibrium. */
  settledStart?: boolean;
  /** Gravity compensation experiment: main baseline, raw preload, hw3b, or the root-preserving candidate. */
  preload?: "none" | "calibrated" | "straightened" | "root-preserving";
};

type ReducedTopology = {
  data: StrandHairData;
  fullToSimGuide: Uint16Array;
  pointLower: Uint16Array;
  pointUpper: Uint16Array;
  pointMix: Float32Array;
};

function uniformIndices(count: number, limit: number | undefined): Uint16Array {
  if (count === 1) return Uint16Array.of(0);
  const selected = Math.min(count, Math.max(2, Math.floor(limit ?? count)));
  const out = new Uint16Array(selected);
  for (let i = 0; i < selected; i++) out[i] = Math.round((i * (count - 1)) / (selected - 1));
  return out;
}

function reduceTopology(source: StrandHairData, options?: StrandHairSimOptions): ReducedTopology {
  const guideSource = uniformIndices(source.guideCount, options?.maxSimGuides);
  const pointSource = uniformIndices(source.pointsPerGuide, options?.maxSimPoints);
  const sg = guideSource.length;
  const sp = pointSource.length;
  const guides = new Float32Array(sg * sp * 4);
  for (let guide = 0; guide < sg; guide++) {
    const sourceGuide = guideSource[guide] as number;
    for (let point = 0; point < sp; point++) {
      const from = (sourceGuide * source.pointsPerGuide + (pointSource[point] as number)) * 4;
      guides.set(source.guides.subarray(from, from + 4), (guide * sp + point) * 4);
    }
  }

  const fullToSimGuide = new Uint16Array(source.guideCount);
  // Ownership is not nearest-root alone: adjacent roots across a part can grow to
  // opposite sides of the head, and transferring the wrong guide's displacement
  // along the whole curve drags the omitted guide across the head. Score a
  // candidate by its root distance plus a shape term (mean squared distance
  // between corresponding rest-curve samples every 4 points) so motion comes
  // from a selected guide that grows the same way. Construction-time only.
  const shapeSamples = Math.ceil(source.pointsPerGuide / 4);
  for (let guide = 0; guide < source.guideCount; guide++) {
    const root = guide * source.pointsPerGuide * 4;
    let nearest = 0;
    let bestScore = Infinity;
    for (let candidate = 0; candidate < sg; candidate++) {
      const selectedGuide = guideSource[candidate] as number;
      const selectedRoot = selectedGuide * source.pointsPerGuide * 4;
      const dx = (source.guides[root] as number) - (source.guides[selectedRoot] as number);
      const dy = (source.guides[root + 1] as number) - (source.guides[selectedRoot + 1] as number);
      const dz = (source.guides[root + 2] as number) - (source.guides[selectedRoot + 2] as number);
      const rootD2 = dx * dx + dy * dy + dz * dz;
      // Score >= rootD2, so a candidate whose root distance alone cannot beat
      // the best complete score never needs its shape evaluated.
      if (rootD2 >= bestScore) continue;
      let shapeSum = 0;
      for (let point = 0; point < source.pointsPerGuide; point += 4) {
        const a = root + point * 4;
        const b = selectedRoot + point * 4;
        const sx = (source.guides[a] as number) - (source.guides[b] as number);
        const sy = (source.guides[a + 1] as number) - (source.guides[b + 1] as number);
        const sz = (source.guides[a + 2] as number) - (source.guides[b + 2] as number);
        shapeSum += sx * sx + sy * sy + sz * sz;
      }
      const score = rootD2 + 0.0625 * (shapeSum / shapeSamples);
      if (score < bestScore) {
        bestScore = score;
        nearest = candidate;
      }
    }
    fullToSimGuide[guide] = nearest;
  }
  // A selected guide always owns its own motion even when two roots coincide.
  for (let candidate = 0; candidate < sg; candidate++) {
    fullToSimGuide[guideSource[candidate] as number] = candidate;
  }

  const pointLower = new Uint16Array(source.pointsPerGuide);
  const pointUpper = new Uint16Array(source.pointsPerGuide);
  const pointMix = new Float32Array(source.pointsPerGuide);
  let lower = 0;
  for (let point = 0; point < source.pointsPerGuide; point++) {
    while (lower + 1 < sp - 1 && (pointSource[lower + 1] as number) < point) lower++;
    const upper = Math.min(lower + 1, sp - 1);
    const a = pointSource[lower] as number;
    const b = pointSource[upper] as number;
    pointLower[point] = lower;
    pointUpper[point] = upper;
    pointMix[point] = b > a ? (point - a) / (b - a) : 0;
  }

  const childG0 = new Uint16Array(source.childCount);
  const childG1 = new Uint16Array(source.childCount);
  const childG2 = new Uint16Array(source.childCount);
  for (let child = 0; child < source.childCount; child++) {
    childG0[child] = fullToSimGuide[source.childG0[child] as number] as number;
    childG1[child] = fullToSimGuide[source.childG1[child] as number] as number;
    childG2[child] = fullToSimGuide[source.childG2[child] as number] as number;
  }
  return {
    data: { ...source, guideCount: sg, pointsPerGuide: sp, guides, childG0, childG1, childG2 },
    fullToSimGuide,
    pointLower,
    pointUpper,
    pointMix,
  };
}

/** All simulated guides; preallocated, no per-frame allocation in step(). */
export class StrandHairSim {
  readonly guideCount: number;
  readonly pointsPerGuide: number;
  readonly headCentre: [number, number, number];
  readonly headRadii: [number, number, number];
  readonly boundRadius: number;
  readonly restHeadLocal: Float32Array;
  gravity: boolean;
  wind: number;

  private readonly pos: Float64Array;
  private readonly prev: Float64Array;
  private readonly target: Float64Array;
  private readonly pred: Float64Array;
  private readonly xold: Float64Array;
  private readonly corr: Float64Array;
  private readonly contact: Uint8Array;
  private readonly pin: Uint8Array;
  private readonly reach: Float64Array;
  private readonly bendCos: Float32Array;
  private readonly bendSin: Float32Array;
  private readonly preload: Float64Array;
  private readonly rest: Float32Array;
  private readonly base: Float32Array;
  private readonly data: StrandHairData;
  private readonly sourceGuides: Float32Array;
  private readonly simGuideCount: number;
  private readonly simPointsPerGuide: number;
  private readonly fullToSimGuide: Uint16Array;
  private readonly pointLower: Uint16Array;
  private readonly pointUpper: Uint16Array;
  private readonly pointMix: Float32Array;
  private readonly simHeadLocal: Float32Array;
  private readonly reduced: boolean;
  private settledHeadLocal: Float32Array | null = null;
  private readonly settledStart: boolean;
  private readonly shellK: Float32Array | null;
  private readonly shellEl: number;
  private readonly shellAz: number;
  private readonly headPrev = new Matrix4();
  private readonly headCurr = new Matrix4();
  private readonly headInv = new Matrix4();
  private readonly mixM = new Matrix4();
  private readonly preloadMode: NonNullable<StrandHairSimOptions["preload"]>;
  private ready = false;

  constructor(source: StrandHairData, options?: StrandHairSimOptions) {
    const topology = reduceTopology(source, options);
    this.data = topology.data;
    const g = this.data.guideCount;
    const p = this.data.pointsPerGuide;
    this.guideCount = source.guideCount;
    this.pointsPerGuide = source.pointsPerGuide;
    this.simGuideCount = g;
    this.simPointsPerGuide = p;
    this.sourceGuides = source.guides;
    this.fullToSimGuide = topology.fullToSimGuide;
    this.pointLower = topology.pointLower;
    this.pointUpper = topology.pointUpper;
    this.pointMix = topology.pointMix;
    this.simHeadLocal = new Float32Array(g * p * 3);
    this.reduced = g !== source.guideCount || p !== source.pointsPerGuide;
    this.settledStart = options?.settledStart !== false;
    this.gravity = options?.gravity ?? true;
    this.wind = options?.wind ?? 0.5;
    this.preloadMode = options?.preload ?? "root-preserving";
    this.pos = new Float64Array(g * p * 3);
    this.prev = new Float64Array(g * p * 3);
    this.target = new Float64Array(g * p * 3);
    this.pred = new Float64Array(g * p * 3);
    this.xold = new Float64Array(g * p * 3);
    this.corr = new Float64Array(g * (p + 1) * 3);
    this.contact = new Uint8Array(g * p);
    this.pin = new Uint8Array(g * p);
    this.reach = new Float64Array(g * p);
    for (let guide = 0; guide < g; guide++) {
      for (let i = 0; i < p; i++) {
        const w = this.data.guides[(guide * p + i) * 4 + 3] as number;
        this.pin[guide * p + i] = w <= 0 || i === 0 ? 1 : 0;
      }
      for (let i = 1; i < p; i++) {
        const b = (guide * p + i) * 4;
        const step = Math.hypot(
          (this.data.guides[b] as number) - (this.data.guides[b - 4] as number),
          (this.data.guides[b + 1] as number) - (this.data.guides[b - 3] as number),
          (this.data.guides[b + 2] as number) - (this.data.guides[b - 2] as number),
        );
        this.reach[guide * p + i] = (this.reach[guide * p + i - 1] as number) + step * SWING;
      }
    }
    if (source.skull) {
      const c = source.skull.centre;
      const r = source.skull.radii;
      this.headCentre = [c[0], c[1], c[2]];
      this.headRadii = [r[0] + 0.001, r[1] + 0.001, r[2] + 0.001];
      this.shellK = source.skull.shell ? source.skull.shell.k : null;
      this.shellEl = source.skull.shell ? source.skull.shell.nEl : 0;
      this.shellAz = source.skull.shell ? source.skull.shell.nAz : 0;
    } else {
      const fit = fitSphere(source.guides, source.guideCount, source.pointsPerGuide);
      this.headCentre = fit.centre;
      const r = fit.radius * 0.98;
      this.headRadii = [r, r, r];
      this.shellK = null;
      this.shellEl = 0;
      this.shellAz = 0;
    }
    let bound = 0;
    for (let guide = 0; guide < source.guideCount; guide++) {
      for (let i = 0; i < source.pointsPerGuide; i++) {
        const b = (guide * source.pointsPerGuide + i) * 4;
        const dx = (source.guides[b] as number) - this.headCentre[0];
        const dy = (source.guides[b + 1] as number) - this.headCentre[1];
        const dz = (source.guides[b + 2] as number) - this.headCentre[2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d > bound) bound = d;
      }
    }
    this.boundRadius = bound + source.frizz + 0.02;
    this.rest = new Float32Array(this.data.guides);
    this.bendCos = new Float32Array(g * p);
    this.bendSin = new Float32Array(g * p);
    {
      const straightRad = (BEND_MAX_DEG * Math.PI) / 180;
      const straightCos = Math.cos(straightRad);
      const straightSin = Math.sin(straightRad);
      for (let idx = 0; idx < g * p; idx++) {
        this.bendCos[idx] = straightCos;
        this.bendSin[idx] = straightSin;
      }
      for (let guide = 0; guide < g; guide++) {
        for (let i = 1; i < p - 1; i++) {
          const b = (guide * p + i) * 4;
          const rest = this.rest;
          const ax = (rest[b] as number) - (rest[b - 4] as number);
          const ay = (rest[b + 1] as number) - (rest[b - 3] as number);
          const az = (rest[b + 2] as number) - (rest[b - 2] as number);
          const bx = (rest[b + 4] as number) - (rest[b] as number);
          const by = (rest[b + 5] as number) - (rest[b + 1] as number);
          const bz = (rest[b + 6] as number) - (rest[b + 2] as number);
          const la = Math.hypot(ax, ay, az);
          const lb = Math.hypot(bx, by, bz);
          if (!(la > 0) || !(lb > 0)) continue;
          const cosTurn = Math.max(-1, Math.min(1, (ax * bx + ay * by + az * bz) / (la * lb)));
          const restDeg = (Math.acos(cosTurn) * 180) / Math.PI;
          const maxDeg = Math.min(180, Math.max(BEND_MAX_DEG, restDeg + BEND_REST_SLACK_DEG));
          const maxRad = (maxDeg * Math.PI) / 180;
          this.bendCos[guide * p + i] = Math.cos(maxRad);
          this.bendSin[guide * p + i] = Math.sin(maxRad);
        }
      }
    }
    this.restHeadLocal = new Float32Array(source.guides);
    this.base = new Float32Array(this.rest);
    this.preload = new Float64Array(g * p * 3);
    if (this.gravity && this.preloadMode === "root-preserving") {
      this.captureLiftedMainShape();
      this.smoothLiftedBase();
    }
    if (this.gravity && this.preloadMode === "straightened") this.straightenBase(false);
    if (this.gravity && this.preloadMode !== "none") {
      this.calibratePreload();
      this.smoothPreload();
      if (this.preloadMode === "root-preserving") this.coherePreload();
      if (this.settledStart) this.captureSettledEquilibrium();
    }
  }

  /** Seal the final compensated reference's 180 Hz equilibrium for first pose/reset. */
  private captureSettledEquilibrium(): void {
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const savedWind = this.wind;
    this.wind = 0;
    this.pose(identity, true);
    for (let frame = 0; frame < ROOT_CAPTURE_FRAMES; frame++) {
      const t = frame / 90;
      this.substep(identity, identity, t, SUBSTEP);
      this.substep(identity, identity, t + SUBSTEP, SUBSTEP);
    }
    this.settledHeadLocal = new Float32Array(this.pos);
    this.wind = savedWind;
  }

  /**
   * hw3b straightening: Laplacian smooth of the shape reference with root and
   * tip fixed (pinned points never move). Removes groom curl down to the
   * sagged-hair straightness without moving tips, so the side sheets hang
   * sleek against the face instead of standing out frizzy.
   */
  private straightenBase(preserveRoot: boolean): void {
    const g = this.simGuideCount;
    const p = this.simPointsPerGuide;
    for (let pass = 0; pass < STRAIGHT_PASSES; pass++) {
      const source = this.base;
      for (let guide = 0; guide < g; guide++) {
        const begin = this.preloadMode === "root-preserving" ? 2 : 1;
        for (let i = begin; i < p - 1; i++) {
          if (this.pin[guide * p + i] === 1 || (preserveRoot && i === 1)) continue;
          const b = (guide * p + i) * 4;
          for (let q = 0; q < 3; q++) {
            const prev = source[b - 4 + q] as number;
            const cur = source[b + q] as number;
            const next = source[b + 4 + q] as number;
            this.base[b + q] = cur * 0.5 + ((prev + next) / 2) * 0.5;
          }
        }
      }
    }
  }

  /** Lift main's coherent settled curve back to the groom tip while keeping the crown close to main. */
  private captureLiftedMainShape(): void {
    const g = this.simGuideCount;
    const p = this.simPointsPerGuide;
    const savedWind = this.wind;
    this.wind = 0;
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    this.pose(identity, true);
    for (let frame = 0; frame < ROOT_CAPTURE_FRAMES; frame++) {
      const t = frame / 90;
      this.substep(identity, identity, t, SUBSTEP);
      this.substep(identity, identity, t + SUBSTEP, SUBSTEP);
    }
    const rest = this.rest;
    for (let guide = 0; guide < g; guide++) {
      const tipS = (guide * p + p - 1) * 3;
      const tipB = (guide * p + p - 1) * 4;
      const liftX = (rest[tipB] as number) - (this.pos[tipS] as number);
      const liftY = (rest[tipB + 1] as number) - (this.pos[tipS + 1] as number);
      const liftZ = (rest[tipB + 2] as number) - (this.pos[tipS + 2] as number);
      for (let i = 0; i < p; i++) {
        // A linear lift has zero discrete second difference: it restores the
        // tip without adding high-frequency curvature or child-guide fanning.
        const lift = i / (p - 1);
        const s = (guide * p + i) * 3;
        const b = (guide * p + i) * 4;
        if (i === 1) {
          this.base[b] = ((this.pos[s] as number) + liftX * lift) * 0.75 + (rest[b] as number) * 0.25;
          this.base[b + 1] = ((this.pos[s + 1] as number) + liftY * lift) * 0.75 + (rest[b + 1] as number) * 0.25;
          this.base[b + 2] = ((this.pos[s + 2] as number) + liftZ * lift) * 0.75 + (rest[b + 2] as number) * 0.25;
        } else {
          this.base[b] = (this.pos[s] as number) + liftX * lift;
          this.base[b + 1] = (this.pos[s + 1] as number) + liftY * lift;
          this.base[b + 2] = (this.pos[s + 2] as number) + liftZ * lift;
        }
      }
    }
    this.wind = savedWind;
  }

  /** Pre-compensate the calibration's residual roughness without changing the first segment or tip. */
  private smoothLiftedBase(): void {
    const g = this.simGuideCount;
    const p = this.simPointsPerGuide;
    const source = new Float32Array(this.base);
    for (let guide = 0; guide < g; guide++) {
      for (let i = 2; i < p - 1; i++) {
        if (this.pin[guide * p + i] === 1) continue;
        const b = (guide * p + i) * 4;
        for (let axis = 0; axis < 3; axis++) {
          const lap = ((source[b - 4 + axis] as number) + (source[b + 4 + axis] as number)) / 2;
          this.base[b + axis] = (source[b + axis] as number) * 0.75 + lap * 0.25;
        }
      }
    }
  }

  /** Low-pass the preload (tip and pinned preserved) to trim residual roughness and sag. */
  private smoothPreload(): void {
    const g = this.simGuideCount;
    const p = this.simPointsPerGuide;
    const passes = this.preloadMode === "root-preserving" ? PRELOAD_SMOOTH : 1;
    for (let pass = 0; pass < passes; pass++) {
      const source = this.preloadMode === "root-preserving" ? new Float64Array(this.preload) : this.preload;
      for (let guide = 0; guide < g; guide++) {
        const tx = this.preload[(guide * p + p - 1) * 3] as number;
        const ty = this.preload[(guide * p + p - 1) * 3 + 1] as number;
        const tz = this.preload[(guide * p + p - 1) * 3 + 2] as number;
        for (let i = 1; i < p - 1; i++) {
          if (this.pin[guide * p + i] === 1) continue;
          const s = (guide * p + i) * 3;
          const px = source[s - 3] as number;
          const py = source[s - 2] as number;
          const pz = source[s - 1] as number;
          const cx = source[s] as number;
          const cy = source[s + 1] as number;
          const cz = source[s + 2] as number;
          const nx = source[s + 3] as number;
          const ny = source[s + 4] as number;
          const nz = source[s + 5] as number;
          this.preload[s] = (px + cx * 2 + nx) / 4;
          this.preload[s + 1] = (py + cy * 2 + ny) / 4;
          this.preload[s + 2] = (pz + cz * 2 + nz) / 4;
        }
        this.preload[(guide * p + p - 1) * 3] = tx;
        this.preload[(guide * p + p - 1) * 3 + 1] = ty;
        this.preload[(guide * p + p - 1) * 3 + 2] = tz;
      }
    }
  }

  /** Neighbor guides share gravity compensation; average that field without moving their distinct groom positions. */
  private coherePreload(): void {
    const g = this.simGuideCount;
    const p = this.simPointsPerGuide;
    const neighbours = Array.from({ length: g }, () => new Set<number>());
    for (let child = 0; child < this.data.childCount; child++) {
      const ids = [this.data.childG0[child] as number, this.data.childG1[child] as number, this.data.childG2[child] as number];
      for (let a = 0; a < 3; a++) for (let b = a + 1; b < 3; b++) {
        if (ids[a] !== ids[b]) {
          (neighbours[ids[a] as number] as Set<number>).add(ids[b] as number);
          (neighbours[ids[b] as number] as Set<number>).add(ids[a] as number);
        }
      }
    }
    const source = new Float64Array(this.preload);
    for (let guide = 0; guide < g; guide++) {
      const linked = neighbours[guide] as Set<number>;
      if (linked.size === 0) continue;
      for (let i = 2; i < p - 1; i++) {
        if (this.pin[guide * p + i] === 1) continue;
        const s = (guide * p + i) * 3;
        for (let axis = 0; axis < 3; axis++) {
          let sum = 0;
          for (const other of linked) sum += source[(other * p + i) * 3 + axis] as number;
          const average = sum / linked.size;
          this.preload[s + axis] = (source[s + axis] as number) * 0.65 + average * 0.35;
        }
      }
    }
  }

  /**
   * Gravity pre-load: the groom already hangs, so the sim would add sag on
   * top. Settle the selected reference with the head at identity, measure each
   * point's equilibrium offset, and lift the shape-matching targets by the
   * opposite. Iterate since the reach clamp and FTL are nonlinear. The lift is
   * head-local and scaled per-frame by uprightness (see substep), so the
   * upright equilibrium holds that reference while world-down gravity still
   * acts when the head tilts or moves.
   */
  private calibratePreload(): void {
    const g = this.simGuideCount;
    const p = this.simPointsPerGuide;
    const rest = this.base;
    const savedWind = this.wind;
    this.wind = 0;
    const me = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    for (let iter = 0; iter < PRELOAD_ITERS; iter++) {
      for (let guide = 0; guide < g; guide++) {
        for (let i = 0; i < p; i++) {
          const b = (guide * p + i) * 4;
          const s = (guide * p + i) * 3;
          const x = rest[b] as number;
          const y = rest[b + 1] as number;
          const z = rest[b + 2] as number;
          this.pos[s] = x;
          this.pos[s + 1] = y;
          this.pos[s + 2] = z;
          this.prev[s] = x;
          this.prev[s + 1] = y;
          this.prev[s + 2] = z;
        }
      }
      for (let f = 0; f < PRELOAD_FRAMES; f++) {
        const t = f / 90;
        this.substep(me, me, t, SUBSTEP);
        this.substep(me, me, t + SUBSTEP, SUBSTEP);
      }
      let maxChange = 0;
      for (let guide = 0; guide < g; guide++) {
        for (let i = 0; i < p; i++) {
          const idx = guide * p + i;
          const s = idx * 3;
          if (this.pin[idx] === 1) {
            this.preload[s] = 0;
            this.preload[s + 1] = 0;
            this.preload[s + 2] = 0;
            continue;
          }
          const b = idx * 4;
          const ox = (this.pos[s] as number) - (rest[b] as number);
          const oy = (this.pos[s + 1] as number) - (rest[b + 1] as number);
          const oz = (this.pos[s + 2] as number) - (rest[b + 2] as number);
          const nx = Math.max(-PRELOAD_CAP, Math.min(PRELOAD_CAP, (this.preload[s] as number) - ox));
          const ny = Math.max(-PRELOAD_CAP, Math.min(PRELOAD_CAP, (this.preload[s + 1] as number) - oy));
          const nz = Math.max(-PRELOAD_CAP, Math.min(PRELOAD_CAP, (this.preload[s + 2] as number) - oz));
          this.preload[s] = nx;
          this.preload[s + 1] = ny;
          this.preload[s + 2] = nz;
          const ch = Math.sqrt(ox * ox + oy * oy + oz * oz);
          if (ch > maxChange) maxChange = ch;
        }
      }
      if (maxChange < 0.0002) break;
    }
    this.wind = savedWind;
  }

  /** Pose the guides at the current head transform with zero velocity. */
  reset(): void {
    this.pose(this.headCurr.elements);
  }

  /**
   * Advance the guides under head motion at the requested fixed rate, at most 4 substeps.
   * Head matrices are interpolated across substeps so fast turns stay smooth.
   */
  step(
    headMatrixWorld: Matrix4,
    dtSeconds: number,
    timeSeconds: number,
    capsules?: Float32Array,
    substepHz = 180,
  ): void {
    if (!this.ready) {
      this.headCurr.copy(headMatrixWorld);
      this.headPrev.copy(headMatrixWorld);
      this.pose(this.headCurr.elements);
      this.ready = true;
    }
    const stepSeconds = 1 / Math.max(1, substepHz);
    const steps = dtSeconds > 0 ? Math.min(Math.round(dtSeconds / stepSeconds), 4) : 0;
    this.headPrev.copy(this.headCurr);
    this.headCurr.copy(headMatrixWorld);
    const pe = this.headPrev.elements;
    const ce = this.headCurr.elements;
    const slow = dtSeconds > 0 ? 1 - (steps * stepSeconds) / dtSeconds : 0;
    const jump = 1 - (MAX_HEAD_SPEED * steps * stepSeconds) / this.headTravel(pe, ce);
    const carried = Math.max(slow, jump);
    if (carried > 0.1) this.carry(Math.min(carried, 1));
    for (let s = 0; s < steps; s++) {
      const a = (s + 1) / steps;
      const me = this.mixM.elements;
      for (let i = 0; i < 16; i++) me[i] = (pe[i] as number) + ((ce[i] as number) - (pe[i] as number)) * a;
      this.mixMToInv();
      this.substep(
        this.mixM.elements, this.headInv.elements,
        timeSeconds - dtSeconds + (dtSeconds * (s + 1)) / steps,
        stepSeconds,
        capsules,
      );
    }
    this.headInv.copy(this.headCurr).invert();
  }

  /** Write head-local guide positions into RGBA texel data (w set to 1). */
  writeHeadLocal(out: Float32Array): void {
    const e = this.headInv.elements;
    const sg = this.simGuideCount;
    const sp = this.simPointsPerGuide;
    if (!this.reduced) {
      for (let guide = 0; guide < sg; guide++) {
        for (let i = 0; i < sp; i++) {
          const s = (guide * sp + i) * 3;
          const x = this.pos[s] as number;
          const y = this.pos[s + 1] as number;
          const z = this.pos[s + 2] as number;
          const o = (guide * sp + i) * 4;
          out[o] = (e[0] as number) * x + (e[4] as number) * y + (e[8] as number) * z + (e[12] as number);
          out[o + 1] = (e[1] as number) * x + (e[5] as number) * y + (e[9] as number) * z + (e[13] as number);
          out[o + 2] = (e[2] as number) * x + (e[6] as number) * y + (e[10] as number) * z + (e[14] as number);
          out[o + 3] = 1;
        }
      }
      return;
    }

    for (let point = 0; point < sg * sp; point++) {
      const s = point * 3;
      const x = this.pos[s] as number;
      const y = this.pos[s + 1] as number;
      const z = this.pos[s + 2] as number;
      this.simHeadLocal[s] = (e[0] as number) * x + (e[4] as number) * y + (e[8] as number) * z + (e[12] as number);
      this.simHeadLocal[s + 1] = (e[1] as number) * x + (e[5] as number) * y + (e[9] as number) * z + (e[13] as number);
      this.simHeadLocal[s + 2] = (e[2] as number) * x + (e[6] as number) * y + (e[10] as number) * z + (e[14] as number);
    }

    const fp = this.pointsPerGuide;
    for (let guide = 0; guide < this.guideCount; guide++) {
      const simulatedGuide = this.fullToSimGuide[guide] as number;
      for (let i = 0; i < fp; i++) {
        const lowerPoint = this.pointLower[i] as number;
        const upperPoint = this.pointUpper[i] as number;
        const mix = this.pointMix[i] as number;
        const lower = (simulatedGuide * sp + lowerPoint) * 3;
        const upper = (simulatedGuide * sp + upperPoint) * 3;
        const lowerRest = (simulatedGuide * sp + lowerPoint) * 4;
        const upperRest = (simulatedGuide * sp + upperPoint) * 4;
        const o = (guide * fp + i) * 4;
        for (let axis = 0; axis < 3; axis++) {
          const lowerDelta = (this.simHeadLocal[lower + axis] as number) - (this.rest[lowerRest + axis] as number);
          const upperDelta = (this.simHeadLocal[upper + axis] as number) - (this.rest[upperRest + axis] as number);
          out[o + axis] = (this.sourceGuides[o + axis] as number)
            + lowerDelta + (upperDelta - lowerDelta) * mix;
        }
        out[o + 3] = 1;
      }
    }
  }

  /** Furthest move this frame of the head centre and of a point 25 cm below it. */
  private headTravel(a: readonly number[], b: readonly number[]): number {
    const [x, y, z] = this.headCentre;
    let far = 1e-9;
    for (const down of [0, 0.25]) {
      let sum = 0;
      for (let r = 0; r < 3; r++) {
        const d = ((b[r] as number) - (a[r] as number)) * x + ((b[r + 4] as number) - (a[r + 4] as number)) * (y - down)
          + ((b[r + 8] as number) - (a[r + 8] as number)) * z + (b[r + 12] as number) - (a[r + 12] as number);
        sum += d * d;
      }
      far = Math.max(far, Math.sqrt(sum));
    }
    return far;
  }

  /** Move the hair rigidly through the part of a frame's head motion that is not simulated, or it would whip. */
  private carry(share: number): void {
    const pe = this.headPrev.elements;
    const ce = this.headCurr.elements;
    const me = this.mixM.elements;
    for (let i = 0; i < 16; i++) me[i] = (pe[i] as number) + ((ce[i] as number) - (pe[i] as number)) * share;
    const e = this.headInv.copy(this.headPrev).invert().premultiply(this.mixM).elements;
    for (const points of [this.pos, this.prev]) {
      for (let s = 0; s < points.length; s += 3) {
        const x = points[s] as number;
        const y = points[s + 1] as number;
        const z = points[s + 2] as number;
        points[s] = (e[0] as number) * x + (e[4] as number) * y + (e[8] as number) * z + (e[12] as number);
        points[s + 1] = (e[1] as number) * x + (e[5] as number) * y + (e[9] as number) * z + (e[13] as number);
        points[s + 2] = (e[2] as number) * x + (e[6] as number) * y + (e[10] as number) * z + (e[14] as number);
      }
    }
    this.headPrev.copy(this.mixM);
  }

  private mixMToInv(): void {
    this.headInv.copy(this.mixM).invert();
  }

  private pose(me: readonly number[], rawRest = false): void {
    const g = this.simGuideCount;
    const p = this.simPointsPerGuide;
    const rest = this.rest;
    const settled = rawRest ? null : this.settledHeadLocal;
    for (let guide = 0; guide < g; guide++) {
      for (let i = 0; i < p; i++) {
        const b = (guide * p + i) * 4;
        const s = (guide * p + i) * 3;
        const x = settled ? settled[s] as number : rest[b] as number;
        const y = settled ? settled[s + 1] as number : rest[b + 1] as number;
        const z = settled ? settled[s + 2] as number : rest[b + 2] as number;
        const wx = (me[0] as number) * x + (me[4] as number) * y + (me[8] as number) * z + (me[12] as number);
        const wy = (me[1] as number) * x + (me[5] as number) * y + (me[9] as number) * z + (me[13] as number);
        const wz = (me[2] as number) * x + (me[6] as number) * y + (me[10] as number) * z + (me[14] as number);
        this.pos[s] = wx;
        this.pos[s + 1] = wy;
        this.pos[s + 2] = wz;
        this.prev[s] = wx;
        this.prev[s + 1] = wy;
        this.prev[s + 2] = wz;
      }
    }
  }

  private substep(
    me: readonly number[],
    ie: readonly number[],
    t: number,
    stepSeconds: number,
    capsules?: Float32Array,
  ): void {
    const g = this.simGuideCount;
    const p = this.simPointsPerGuide;
    const rest = this.rest;
    const ref = this.gravity && this.preloadMode !== "none" ? this.base : rest;
    const grav = this.gravity ? -GRAVITY : 0;
    const wvx = 0.8 * this.wind;
    const wvz = 0.35 * this.wind;
    const timeScale = stepSeconds / SUBSTEP;
    const keep = KEEP ** timeScale;
    let upY = me[5] as number;
    if (upY > 1) upY = 1;
    else if (upY < 0) upY = 0;
    const kPre = !this.gravity || this.preloadMode === "none" || upY <= 0
      ? 0 : upY >= 1 ? 1 : upY ** PRELOAD_FALLOFF;
    for (let guide = 0; guide < g; guide++) {
      const gb = guide * p;
      for (let i = 0; i < p; i++) {
        const b = (gb + i) * 4;
        const s = (gb + i) * 3;
        const x = (ref[b] as number) + (this.preload[s] as number) * kPre;
        const y = (ref[b + 1] as number) + (this.preload[s + 1] as number) * kPre;
        const z = (ref[b + 2] as number) + (this.preload[s + 2] as number) * kPre;
        this.target[s] = (me[0] as number) * x + (me[4] as number) * y + (me[8] as number) * z + (me[12] as number);
        this.target[s + 1] = (me[1] as number) * x + (me[5] as number) * y + (me[9] as number) * z + (me[13] as number);
        this.target[s + 2] = (me[2] as number) * x + (me[6] as number) * y + (me[10] as number) * z + (me[14] as number);
      }
      const base = gb * 3;
      this.pred[base] = this.target[base] as number;
      this.pred[base + 1] = this.target[base + 1] as number;
      this.pred[base + 2] = this.target[base + 2] as number;
      this.xold[base] = this.target[base] as number;
      this.xold[base + 1] = this.target[base + 1] as number;
      this.xold[base + 2] = this.target[base + 2] as number;
      for (let i = 1; i < p; i++) {
        const s = (gb + i) * 3;
        this.contact[gb + i] = 0;
        this.xold[s] = this.pos[s] as number;
        this.xold[s + 1] = this.pos[s + 1] as number;
        this.xold[s + 2] = this.pos[s + 2] as number;
        const free = rest[(gb + i) * 4 + 3] as number;
        if (this.pin[gb + i] === 1) {
          this.pred[s] = this.target[s] as number;
          this.pred[s + 1] = this.target[s + 1] as number;
          this.pred[s + 2] = this.target[s + 2] as number;
          this.xold[s] = this.target[s] as number;
          this.xold[s + 1] = this.target[s + 1] as number;
          this.xold[s + 2] = this.target[s + 2] as number;
          continue;
        }
        const gust = 0.55 + 0.45 * Math.sin(t * WIND_FREQ + guide * 0.37 + free * 2.1);
        const ax = wvx * (gust * free);
        const az = wvz * (gust * free);
        const px = this.pos[s] as number;
        const py = this.pos[s + 1] as number;
        const pz = this.pos[s + 2] as number;
        let nx = px + (px - (this.prev[s] as number)) * keep + ax * stepSeconds * stepSeconds;
        let ny = py + (py - (this.prev[s + 1] as number)) * keep + grav * stepSeconds * stepSeconds;
        let nz = pz + (pz - (this.prev[s + 2] as number)) * keep + az * stepSeconds * stepSeconds;
        const baseK = STIFF_ROOT + (STIFF_TIP - STIFF_ROOT) * free;
        // Positional stiffness is an acceleration term in Verlet integration,
        // so it scales with dt² just like gravity; damping above scales in time.
        const k = Math.min(1, baseK * timeScale * timeScale);
        nx += ((this.target[s] as number) - nx) * k;
        ny += ((this.target[s + 1] as number) - ny) * k;
        nz += ((this.target[s + 2] as number) - nz) * k;
        const ox = nx - (this.target[s] as number);
        const oy = ny - (this.target[s + 1] as number);
        const oz = nz - (this.target[s + 2] as number);
        const away = Math.sqrt(ox * ox + oy * oy + oz * oz);
        const back = away > (this.reach[gb + i] as number) ? (this.reach[gb + i] as number) / away : 1;
        this.pred[s] = (this.target[s] as number) + ox * back;
        this.pred[s + 1] = (this.target[s + 1] as number) + oy * back;
        this.pred[s + 2] = (this.target[s + 2] as number) + oz * back;
      }
      const cx = this.headCentre[0];
      const cy = this.headCentre[1];
      const cz = this.headCentre[2];
      const rx = this.headRadii[0];
      const ry = this.headRadii[1];
      const rz = this.headRadii[2];
      const corrBase = guide * (p + 1) * 3;
      this.corr.fill(0, corrBase, corrBase + (p + 1) * 3);
      for (let i = 1; i < p; i++) {
        if (this.pin[gb + i] === 1) continue;
        const s = (gb + i) * 3;
        const q = (gb + i - 1) * 3;
        const rb = (gb + i) * 4;
        const qb = (gb + i - 1) * 4;
        const tx = (ref[rb] as number) - (ref[qb] as number);
        const ty = (ref[rb + 1] as number) - (ref[qb + 1] as number);
        const tz = (ref[rb + 2] as number) - (ref[qb + 2] as number);
        const restLen = Math.sqrt(tx * tx + ty * ty + tz * tz);
        let dx = (this.pred[s] as number) - (this.pred[q] as number);
        let dy = (this.pred[s + 1] as number) - (this.pred[q + 1] as number);
        let dz = (this.pred[s + 2] as number) - (this.pred[q + 2] as number);
        const dl = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dl > 1e-7) {
          dx /= dl;
          dy /= dl;
          dz /= dl;
        } else {
          const fl = Math.sqrt(tx * tx + 1e-12 + tz * tz) || 1;
          dx = tx / fl;
          dy = -1e-6 / fl;
          dz = tz / fl;
        }
        let hx = (this.pred[q] as number) + dx * restLen;
        let hy = (this.pred[q + 1] as number) + dy * restLen;
        let hz = (this.pred[q + 2] as number) + dz * restLen;
        let lx = (ie[0] as number) * hx + (ie[4] as number) * hy + (ie[8] as number) * hz + (ie[12] as number);
        let ly = (ie[1] as number) * hx + (ie[5] as number) * hy + (ie[9] as number) * hz + (ie[13] as number);
        let lz = (ie[2] as number) * hx + (ie[6] as number) * hy + (ie[10] as number) * hz + (ie[14] as number);
        const e0 = (lx - cx) / rx;
        const e1 = (ly - cy) / ry;
        const e2 = (lz - cz) / rz;
        const el = Math.sqrt(e0 * e0 + e1 * e1 + e2 * e2);
        const kk = el > 1e-6 && this.shellK ? this.shellAt(e0 / el, e1 / el, e2 / el) : 1;
        if (el < kk && el > 1e-6) {
          const push = kk / el;
          lx = cx + (lx - cx) * push;
          ly = cy + (ly - cy) * push;
          lz = cz + (lz - cz) * push;
          hx = (me[0] as number) * lx + (me[4] as number) * ly + (me[8] as number) * lz + (me[12] as number);
          hy = (me[1] as number) * lx + (me[5] as number) * ly + (me[9] as number) * lz + (me[13] as number);
          hz = (me[2] as number) * lx + (me[6] as number) * ly + (me[10] as number) * lz + (me[14] as number);
          let ex = hx - (this.pred[q] as number);
          let ey = hy - (this.pred[q + 1] as number);
          let ez = hz - (this.pred[q + 2] as number);
          const enl = Math.sqrt(ex * ex + ey * ey + ez * ez);
          const sc = enl > 1e-7 ? restLen / enl : 0;
          ex *= sc;
          ey *= sc;
          ez *= sc;
          hx = (this.pred[q] as number) + ex;
          hy = (this.pred[q + 1] as number) + ey;
          hz = (this.pred[q + 2] as number) + ez;
          lx = (ie[0] as number) * hx + (ie[4] as number) * hy + (ie[8] as number) * hz + (ie[12] as number);
          ly = (ie[1] as number) * hx + (ie[5] as number) * hy + (ie[9] as number) * hz + (ie[13] as number);
          lz = (ie[2] as number) * hx + (ie[6] as number) * hy + (ie[10] as number) * hz + (ie[14] as number);
        }
        let bodyContact = false;
        let contactAbx = 0;
        let contactAby = 0;
        let contactAbz = 0;
        if (capsules) {
          for (let c = 0; c + 6 < capsules.length; c += 7) {
            const ax = capsules[c] as number;
            const ay = capsules[c + 1] as number;
            const az = capsules[c + 2] as number;
            const bx = capsules[c + 3] as number;
            const by = capsules[c + 4] as number;
            const bz = capsules[c + 5] as number;
            const radius = capsules[c + 6] as number;
            if (lx < Math.min(ax, bx) - radius || lx > Math.max(ax, bx) + radius
              || ly < Math.min(ay, by) - radius || ly > Math.max(ay, by) + radius
              || lz < Math.min(az, bz) - radius || lz > Math.max(az, bz) + radius) continue;
            const abx = bx - ax;
            const aby = by - ay;
            const abz = bz - az;
            const ab2 = abx * abx + aby * aby + abz * abz;
            const u = ab2 > 1e-12
              ? Math.max(0, Math.min(1, ((lx - ax) * abx + (ly - ay) * aby + (lz - az) * abz) / ab2)) : 0;
            const qx = ax + abx * u;
            const qy = ay + aby * u;
            const qz = az + abz * u;
            let cdx = lx - qx;
            let cdy = ly - qy;
            let cdz = lz - qz;
            let cdl = Math.sqrt(cdx * cdx + cdy * cdy + cdz * cdz);
            if (!(cdl < radius)) continue;
            if (cdl < 1e-8) {
              // Stable perpendicular when a guide lands on the capsule axis.
              if (Math.abs(abx) < Math.abs(aby)) { cdx = 0; cdy = -abz; cdz = aby; }
              else { cdx = -abz; cdy = 0; cdz = abx; }
              cdl = Math.sqrt(cdx * cdx + cdy * cdy + cdz * cdz) || 1;
            }
            const push = radius / cdl;
            lx = qx + cdx * push;
            ly = qy + cdy * push;
            lz = qz + cdz * push;
            bodyContact = true;
            contactAbx = abx;
            contactAby = aby;
            contactAbz = abz;
          }
        }
        if (bodyContact) {
          hx = (me[0] as number) * lx + (me[4] as number) * ly + (me[8] as number) * lz + (me[12] as number);
          hy = (me[1] as number) * lx + (me[5] as number) * ly + (me[9] as number) * lz + (me[13] as number);
          hz = (me[2] as number) * lx + (me[6] as number) * ly + (me[10] as number) * lz + (me[14] as number);
          this.contact[gb + i] = 1;
        }
        // Contact-local bending limit: only when this segment or the solved
        // previous point touched a body capsule this substep. The incoming
        // direction is the already-solved previous segment; the outgoing
        // direction is the length/shell/capsule-corrected candidate above.
        // No-contact segments keep the original path untouched.
        if (capsules && i >= 2 && (bodyContact || this.contact[gb + i - 1] === 1)) {
          let inx = (this.pred[q] as number) - (this.pred[q - 3] as number);
          let iny = (this.pred[q + 1] as number) - (this.pred[q - 2] as number);
          let inz = (this.pred[q + 2] as number) - (this.pred[q - 1] as number);
          const inLen = Math.hypot(inx, iny, inz);
          if (inLen > 1e-12) {
            inx /= inLen;
            iny /= inLen;
            inz /= inLen;
            const bendIdx = gb + i - 1;
            const maxCos = this.bendCos[bendIdx] as number;
            const maxSin = this.bendSin[bendIdx] as number;
            for (let bendIter = 0; bendIter < BEND_MAX_ITERS; bendIter++) {
              let outx = hx - (this.pred[q] as number);
              let outy = hy - (this.pred[q + 1] as number);
              let outz = hz - (this.pred[q + 2] as number);
              const outLen = Math.hypot(outx, outy, outz);
              if (!(outLen > 1e-12)) break;
              outx /= outLen;
              outy /= outLen;
              outz /= outLen;
              const cosTurn = Math.max(-1, Math.min(1, inx * outx + iny * outy + inz * outz));
              if (cosTurn >= maxCos) break;
              let perpx = outx - inx * cosTurn;
              let perpy = outy - iny * cosTurn;
              let perpz = outz - inz * cosTurn;
              let perpLen = Math.hypot(perpx, perpy, perpz);
              if (!(perpLen > 1e-6)) {
                // Antiparallel degeneracy: fall back to the rest tangent of
                // this segment (world-rotated), then the contact capsule axis.
                let rtx = (me[0] as number) * tx + (me[4] as number) * ty + (me[8] as number) * tz;
                let rty = (me[1] as number) * tx + (me[5] as number) * ty + (me[9] as number) * tz;
                let rtz = (me[2] as number) * tx + (me[6] as number) * ty + (me[10] as number) * tz;
                const rtLen = Math.hypot(rtx, rty, rtz);
                if (rtLen > 1e-12) {
                  rtx /= rtLen;
                  rty /= rtLen;
                  rtz /= rtLen;
                  const rd = rtx * inx + rty * iny + rtz * inz;
                  perpx = rtx - inx * rd;
                  perpy = rty - iny * rd;
                  perpz = rtz - inz * rd;
                  perpLen = Math.hypot(perpx, perpy, perpz);
                }
              }
              if (!(perpLen > 1e-6)) {
                let rtx = (me[0] as number) * contactAbx + (me[4] as number) * contactAby + (me[8] as number) * contactAbz;
                let rty = (me[1] as number) * contactAbx + (me[5] as number) * contactAby + (me[9] as number) * contactAbz;
                let rtz = (me[2] as number) * contactAbx + (me[6] as number) * contactAby + (me[10] as number) * contactAbz;
                const rtLen = Math.hypot(rtx, rty, rtz);
                if (rtLen > 1e-12) {
                  rtx /= rtLen;
                  rty /= rtLen;
                  rtz /= rtLen;
                  const rd = rtx * inx + rty * iny + rtz * inz;
                  perpx = rtx - inx * rd;
                  perpy = rty - iny * rd;
                  perpz = rtz - inz * rd;
                  perpLen = Math.hypot(perpx, perpy, perpz);
                }
              }
              if (!(perpLen > 1e-6)) {
                // Last deterministic resort: the world axis least aligned
                // with the incoming direction, orthogonalised against it.
                const axi = Math.abs(inx) <= Math.abs(iny) && Math.abs(inx) <= Math.abs(inz) ? 0
                  : Math.abs(iny) <= Math.abs(inz) ? 1 : 2;
                const axx = axi === 0 ? 1 : 0;
                const axy = axi === 1 ? 1 : 0;
                const axz = axi === 2 ? 1 : 0;
                const ad = axx * inx + axy * iny + axz * inz;
                perpx = axx - inx * ad;
                perpy = axy - iny * ad;
                perpz = axz - inz * ad;
                perpLen = Math.hypot(perpx, perpy, perpz);
              }
              if (!(perpLen > 1e-12)) break;
              perpx /= perpLen;
              perpy /= perpLen;
              perpz /= perpLen;
              hx = (this.pred[q] as number) + (inx * maxCos + perpx * maxSin) * restLen;
              hy = (this.pred[q + 1] as number) + (iny * maxCos + perpy * maxSin) * restLen;
              hz = (this.pred[q + 2] as number) + (inz * maxCos + perpz * maxSin) * restLen;
              // Repeat shell and capsule projection at the bounded point.
              lx = (ie[0] as number) * hx + (ie[4] as number) * hy + (ie[8] as number) * hz + (ie[12] as number);
              ly = (ie[1] as number) * hx + (ie[5] as number) * hy + (ie[9] as number) * hz + (ie[13] as number);
              lz = (ie[2] as number) * hx + (ie[6] as number) * hy + (ie[10] as number) * hz + (ie[14] as number);
              {
                const be0 = (lx - cx) / rx;
                const be1 = (ly - cy) / ry;
                const be2 = (lz - cz) / rz;
                const bel = Math.sqrt(be0 * be0 + be1 * be1 + be2 * be2);
                const bkk = bel > 1e-6 && this.shellK ? this.shellAt(be0 / bel, be1 / bel, be2 / bel) : 1;
                if (bel < bkk && bel > 1e-6) {
                  const push = bkk / bel;
                  lx = cx + (lx - cx) * push;
                  ly = cy + (ly - cy) * push;
                  lz = cz + (lz - cz) * push;
                  hx = (me[0] as number) * lx + (me[4] as number) * ly + (me[8] as number) * lz + (me[12] as number);
                  hy = (me[1] as number) * lx + (me[5] as number) * ly + (me[9] as number) * lz + (me[13] as number);
                  hz = (me[2] as number) * lx + (me[6] as number) * ly + (me[10] as number) * lz + (me[14] as number);
                  let ex = hx - (this.pred[q] as number);
                  let ey = hy - (this.pred[q + 1] as number);
                  let ez = hz - (this.pred[q + 2] as number);
                  const enl = Math.sqrt(ex * ex + ey * ey + ez * ez);
                  const sc = enl > 1e-7 ? restLen / enl : 0;
                  ex *= sc;
                  ey *= sc;
                  ez *= sc;
                  hx = (this.pred[q] as number) + ex;
                  hy = (this.pred[q + 1] as number) + ey;
                  hz = (this.pred[q + 2] as number) + ez;
                }
              }
              lx = (ie[0] as number) * hx + (ie[4] as number) * hy + (ie[8] as number) * hz + (ie[12] as number);
              ly = (ie[1] as number) * hx + (ie[5] as number) * hy + (ie[9] as number) * hz + (ie[13] as number);
              lz = (ie[2] as number) * hx + (ie[6] as number) * hy + (ie[10] as number) * hz + (ie[14] as number);
              let bendContact = false;
              for (let c = 0; c + 6 < capsules.length; c += 7) {
                const ax = capsules[c] as number;
                const ay = capsules[c + 1] as number;
                const az = capsules[c + 2] as number;
                const bx = capsules[c + 3] as number;
                const by = capsules[c + 4] as number;
                const bz = capsules[c + 5] as number;
                const radius = capsules[c + 6] as number;
                if (lx < Math.min(ax, bx) - radius || lx > Math.max(ax, bx) + radius
                  || ly < Math.min(ay, by) - radius || ly > Math.max(ay, by) + radius
                  || lz < Math.min(az, bz) - radius || lz > Math.max(az, bz) + radius) continue;
                const abx = bx - ax;
                const aby = by - ay;
                const abz = bz - az;
                const ab2 = abx * abx + aby * aby + abz * abz;
                const u = ab2 > 1e-12
                  ? Math.max(0, Math.min(1, ((lx - ax) * abx + (ly - ay) * aby + (lz - az) * abz) / ab2)) : 0;
                const qx = ax + abx * u;
                const qy = ay + aby * u;
                const qz = az + abz * u;
                let cdx = lx - qx;
                let cdy = ly - qy;
                let cdz = lz - qz;
                let cdl = Math.sqrt(cdx * cdx + cdy * cdy + cdz * cdz);
                if (!(cdl < radius)) continue;
                if (cdl < 1e-8) {
                  if (Math.abs(abx) < Math.abs(aby)) { cdx = 0; cdy = -abz; cdz = aby; }
                  else { cdx = -abz; cdy = 0; cdz = abx; }
                  cdl = Math.sqrt(cdx * cdx + cdy * cdy + cdz * cdz) || 1;
                }
                const push = radius / cdl;
                lx = qx + cdx * push;
                ly = qy + cdy * push;
                lz = qz + cdz * push;
                bendContact = true;
                contactAbx = abx;
                contactAby = aby;
                contactAbz = abz;
              }
              if (bendContact) {
                hx = (me[0] as number) * lx + (me[4] as number) * ly + (me[8] as number) * lz + (me[12] as number);
                hy = (me[1] as number) * lx + (me[5] as number) * ly + (me[9] as number) * lz + (me[13] as number);
                hz = (me[2] as number) * lx + (me[6] as number) * ly + (me[10] as number) * lz + (me[14] as number);
                bodyContact = true;
                this.contact[gb + i] = 1;
              }
            }
          }
        }
        const co = corrBase + i * 3;
        this.corr[co] = hx - (this.pred[s] as number);
        this.corr[co + 1] = hy - (this.pred[s + 1] as number);
        this.corr[co + 2] = hz - (this.pred[s + 2] as number);
        this.pred[s] = hx;
        this.pred[s + 1] = hy;
        this.pred[s + 2] = hz;
      }
      for (let i = 0; i < p; i++) {
        const s = (gb + i) * 3;
        this.pos[s] = this.pred[s] as number;
        this.pos[s + 1] = this.pred[s + 1] as number;
        this.pos[s + 2] = this.pred[s + 2] as number;
        if (this.pin[gb + i] === 1) {
          this.prev[s] = this.pred[s] as number;
          this.prev[s + 1] = this.pred[s + 1] as number;
          this.prev[s + 2] = this.pred[s + 2] as number;
        } else if (this.contact[gb + i] === 1) {
          this.prev[s] = (this.pred[s] as number) - ((this.pred[s] as number) - (this.xold[s] as number)) * CONTACT_KEEP;
          this.prev[s + 1] = (this.pred[s + 1] as number)
            - ((this.pred[s + 1] as number) - (this.xold[s + 1] as number)) * CONTACT_KEEP;
          this.prev[s + 2] = (this.pred[s + 2] as number)
            - ((this.pred[s + 2] as number) - (this.xold[s + 2] as number)) * CONTACT_KEEP;
        } else {
          const co = corrBase + (i + 1) * 3;
          this.prev[s] = (this.xold[s] as number) + FTL * (this.corr[co] as number);
          this.prev[s + 1] = (this.xold[s + 1] as number) + FTL * (this.corr[co + 1] as number);
          this.prev[s + 2] = (this.xold[s + 2] as number) + FTL * (this.corr[co + 2] as number);
        }
      }
    }
  }

  private shellAt(dx: number, dy: number, dz: number): number {
    const k = this.shellK as Float32Array;
    const ne = this.shellEl;
    const na = this.shellAz;
    const az = Math.atan2(dx, dz);
    const el = Math.asin(Math.min(Math.max(dy, -1), 1));
    const fa = ((az + Math.PI) / (2 * Math.PI)) * na - 0.5;
    const fe = Math.min(Math.max(((el + Math.PI / 2) / Math.PI) * ne - 0.5, 0), ne - 1);
    const fa0 = Math.floor(fa);
    const wa = fa - fa0;
    const a0 = (((fa0 % na) + na) % na + na) % na;
    const a1 = (a0 + 1) % na;
    const e0 = Math.min(Math.floor(fe), ne - 2);
    const we = fe - e0;
    const k00 = k[e0 * na + a0] as number;
    const k01 = k[e0 * na + a1] as number;
    const k10 = k[(e0 + 1) * na + a0] as number;
    const k11 = k[(e0 + 1) * na + a1] as number;
    return (k00 * (1 - wa) + k01 * wa) * (1 - we) + (k10 * (1 - wa) + k11 * wa) * we;
  }
}
