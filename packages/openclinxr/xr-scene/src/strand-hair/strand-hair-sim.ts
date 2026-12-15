/** CPU port of hair.metal `hair_simulate`: Verlet guides with shape matching and shell collision. */

import { Matrix4 } from "three";
import { fitSphere } from "./strand-hair-file.js";
import type { StrandHairData } from "./strand-hair-file.js";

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
const PRELOAD_SMOOTH = 1;

export type StrandHairSimOptions = {
  wind?: number;
  gravity?: boolean;
};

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
  private readonly pin: Uint8Array;
  private readonly reach: Float64Array;
  private readonly preload: Float64Array;
  private readonly base: Float32Array;
  private readonly shellK: Float32Array | null;
  private readonly shellEl: number;
  private readonly shellAz: number;
  private readonly headPrev = new Matrix4();
  private readonly headCurr = new Matrix4();
  private readonly headInv = new Matrix4();
  private readonly mixM = new Matrix4();
  private ready = false;

  constructor(private readonly data: StrandHairData, options?: StrandHairSimOptions) {
    const g = data.guideCount;
    const p = data.pointsPerGuide;
    this.guideCount = g;
    this.pointsPerGuide = p;
    this.gravity = options?.gravity ?? true;
    this.wind = options?.wind ?? 0.5;
    this.pos = new Float64Array(g * p * 3);
    this.prev = new Float64Array(g * p * 3);
    this.target = new Float64Array(g * p * 3);
    this.pred = new Float64Array(g * p * 3);
    this.xold = new Float64Array(g * p * 3);
    this.corr = new Float64Array(g * (p + 1) * 3);
    this.pin = new Uint8Array(g * p);
    this.reach = new Float64Array(g * p);
    for (let guide = 0; guide < g; guide++) {
      for (let i = 0; i < p; i++) {
        const w = data.guides[(guide * p + i) * 4 + 3] as number;
        this.pin[guide * p + i] = w <= 0 || i === 0 ? 1 : 0;
      }
      for (let i = 1; i < p; i++) {
        const b = (guide * p + i) * 4;
        const step = Math.hypot(
          (data.guides[b] as number) - (data.guides[b - 4] as number),
          (data.guides[b + 1] as number) - (data.guides[b - 3] as number),
          (data.guides[b + 2] as number) - (data.guides[b - 2] as number),
        );
        this.reach[guide * p + i] = (this.reach[guide * p + i - 1] as number) + step * SWING;
      }
    }
    if (data.skull) {
      const c = data.skull.centre;
      const r = data.skull.radii;
      this.headCentre = [c[0], c[1], c[2]];
      this.headRadii = [r[0] + 0.001, r[1] + 0.001, r[2] + 0.001];
      this.shellK = data.skull.shell ? data.skull.shell.k : null;
      this.shellEl = data.skull.shell ? data.skull.shell.nEl : 0;
      this.shellAz = data.skull.shell ? data.skull.shell.nAz : 0;
    } else {
      const fit = fitSphere(data.guides, g, p);
      this.headCentre = fit.centre;
      const r = fit.radius * 0.98;
      this.headRadii = [r, r, r];
      this.shellK = null;
      this.shellEl = 0;
      this.shellAz = 0;
    }
    let bound = 0;
    for (let guide = 0; guide < g; guide++) {
      for (let i = 0; i < p; i++) {
        const b = (guide * p + i) * 4;
        const dx = (data.guides[b] as number) - this.headCentre[0];
        const dy = (data.guides[b + 1] as number) - this.headCentre[1];
        const dz = (data.guides[b + 2] as number) - this.headCentre[2];
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (d > bound) bound = d;
      }
    }
    this.boundRadius = bound + data.frizz + 0.02;
    this.restHeadLocal = new Float32Array(data.guides);
    this.base = new Float32Array(data.guides);
    if (this.gravity) this.straightenBase();
    this.preload = new Float64Array(g * p * 3);
    if (this.gravity) {
      this.calibratePreload();
      this.smoothPreload();
    }
  }

  /**
   * hw3b straightening: Laplacian smooth of the shape reference with root and
   * tip fixed (pinned points never move). Removes groom curl down to the
   * sagged-hair straightness without moving tips, so the side sheets hang
   * sleek against the face instead of standing out frizzy.
   */
  private straightenBase(): void {
    const { guideCount: g, pointsPerGuide: p } = this;
    for (let pass = 0; pass < STRAIGHT_PASSES; pass++) {
      for (let guide = 0; guide < g; guide++) {
        for (let i = 1; i < p - 1; i++) {
          if (this.pin[guide * p + i] === 1) continue;
          const b = (guide * p + i) * 4;
          for (let q = 0; q < 3; q++) {
            const prev = this.base[b - 4 + q] as number;
            const cur = this.base[b + q] as number;
            const next = this.base[b + 4 + q] as number;
            this.base[b + q] = cur * 0.5 + ((prev + next) / 2) * 0.5;
          }
        }
      }
    }
  }

  /** Low-pass the preload (tip and pinned preserved) to trim residual max. */
  private smoothPreload(): void {
    const { guideCount: g, pointsPerGuide: p } = this;
    for (let pass = 0; pass < PRELOAD_SMOOTH; pass++) {
      for (let guide = 0; guide < g; guide++) {
        const tx = this.preload[(guide * p + p - 1) * 3] as number;
        const ty = this.preload[(guide * p + p - 1) * 3 + 1] as number;
        const tz = this.preload[(guide * p + p - 1) * 3 + 2] as number;
        for (let i = 1; i < p - 1; i++) {
          if (this.pin[guide * p + i] === 1) continue;
          const s = (guide * p + i) * 3;
          const px = this.preload[s - 3] as number;
          const py = this.preload[s - 2] as number;
          const pz = this.preload[s - 1] as number;
          const cx = this.preload[s] as number;
          const cy = this.preload[s + 1] as number;
          const cz = this.preload[s + 2] as number;
          const nx = this.preload[s + 3] as number;
          const ny = this.preload[s + 4] as number;
          const nz = this.preload[s + 5] as number;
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

  /**
   * Gravity pre-load: the groom already hangs, so the sim would add sag on
   * top. Straighten the reference once (hw3b: Laplacian with root/tip fixed,
   * see straightenBase), then settle with the head at identity (groom frame)
   * with wind off, measure each point's equilibrium offset, and lift the
   * shape-matching targets by the opposite. Iterate since the reach clamp and
   * FTL are nonlinear. The lift is head-local and scaled per-frame by
   * uprightness (see substep), so the upright equilibrium equals the
   * straightened groom (tips identical) while world-down gravity still acts
   * when the head tilts or moves.
   */
  private calibratePreload(): void {
    const { guideCount: g, pointsPerGuide: p } = this;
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
        this.substep(me, me, t);
        this.substep(me, me, t + SUBSTEP);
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
   * Advance the guides under head motion; 1/180 s substeps, at most 4.
   * Head matrices are interpolated across substeps so fast turns stay smooth.
   */
  step(headMatrixWorld: Matrix4, dtSeconds: number, timeSeconds: number): void {
    if (!this.ready) {
      this.headCurr.copy(headMatrixWorld);
      this.headPrev.copy(headMatrixWorld);
      this.pose(this.headCurr.elements);
      this.ready = true;
    }
    const steps = dtSeconds > 0 ? Math.min(Math.round(dtSeconds / SUBSTEP), 4) : 0;
    this.headPrev.copy(this.headCurr);
    this.headCurr.copy(headMatrixWorld);
    const pe = this.headPrev.elements;
    const ce = this.headCurr.elements;
    const slow = 1 - (steps * SUBSTEP) / dtSeconds;
    const jump = 1 - (MAX_HEAD_SPEED * steps * SUBSTEP) / this.headTravel(pe, ce);
    const carried = Math.max(slow, jump);
    if (carried > 0.1) this.carry(Math.min(carried, 1));
    for (let s = 0; s < steps; s++) {
      const a = (s + 1) / steps;
      const me = this.mixM.elements;
      for (let i = 0; i < 16; i++) me[i] = (pe[i] as number) + ((ce[i] as number) - (pe[i] as number)) * a;
      this.mixMToInv();
      this.substep(this.mixM.elements, this.headInv.elements, timeSeconds - dtSeconds + (dtSeconds * (s + 1)) / steps);
    }
    this.headInv.copy(this.headCurr).invert();
  }

  /** Write head-local guide positions into RGBA texel data (w set to 1). */
  writeHeadLocal(out: Float32Array): void {
    const e = this.headInv.elements;
    const { guideCount: g, pointsPerGuide: p } = this;
    for (let guide = 0; guide < g; guide++) {
      for (let i = 0; i < p; i++) {
        const s = (guide * p + i) * 3;
        const x = this.pos[s] as number;
        const y = this.pos[s + 1] as number;
        const z = this.pos[s + 2] as number;
        const o = (guide * p + i) * 4;
        out[o] = (e[0] as number) * x + (e[4] as number) * y + (e[8] as number) * z + (e[12] as number);
        out[o + 1] = (e[1] as number) * x + (e[5] as number) * y + (e[9] as number) * z + (e[13] as number);
        out[o + 2] = (e[2] as number) * x + (e[6] as number) * y + (e[10] as number) * z + (e[14] as number);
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

  private pose(me: readonly number[]): void {
    const { guideCount: g, pointsPerGuide: p, data: guides } = this;
    const rest = guides.guides;
    for (let guide = 0; guide < g; guide++) {
      for (let i = 0; i < p; i++) {
        const b = (guide * p + i) * 4;
        const x = rest[b] as number;
        const y = rest[b + 1] as number;
        const z = rest[b + 2] as number;
        const wx = (me[0] as number) * x + (me[4] as number) * y + (me[8] as number) * z + (me[12] as number);
        const wy = (me[1] as number) * x + (me[5] as number) * y + (me[9] as number) * z + (me[13] as number);
        const wz = (me[2] as number) * x + (me[6] as number) * y + (me[10] as number) * z + (me[14] as number);
        const s = (guide * p + i) * 3;
        this.pos[s] = wx;
        this.pos[s + 1] = wy;
        this.pos[s + 2] = wz;
        this.prev[s] = wx;
        this.prev[s + 1] = wy;
        this.prev[s + 2] = wz;
      }
    }
  }

  private substep(me: readonly number[], ie: readonly number[], t: number): void {
    const { guideCount: g, pointsPerGuide: p } = this;
    const rest = this.data.guides;
    const ref = this.gravity ? this.base : rest;
    const grav = this.gravity ? -GRAVITY : 0;
    const wvx = 0.8 * this.wind;
    const wvz = 0.35 * this.wind;
    let upY = me[5] as number;
    if (upY > 1) upY = 1;
    else if (upY < 0) upY = 0;
    const kPre = !this.gravity || upY <= 0 ? 0 : upY >= 1 ? 1 : Math.pow(upY, PRELOAD_FALLOFF);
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
        let nx = px + (px - (this.prev[s] as number)) * KEEP + ax * SUBSTEP * SUBSTEP;
        let ny = py + (py - (this.prev[s + 1] as number)) * KEEP + grav * SUBSTEP * SUBSTEP;
        let nz = pz + (pz - (this.prev[s + 2] as number)) * KEEP + az * SUBSTEP * SUBSTEP;
        const k = STIFF_ROOT + (STIFF_TIP - STIFF_ROOT) * free;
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
