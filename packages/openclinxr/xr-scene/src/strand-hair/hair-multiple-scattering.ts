/**
 * A31 S2: shared, energy-conserving inter-fibre multiple scattering.
 *
 * One bounded transport approximation consumed by BOTH advanced THREE
 * surfaces (parity harness `parity-advanced-hair.ts` and production
 * `createStrandHair`): a six-direction discrete-ordinates (DO) iteration
 * over the conservative fibre-density grid (hair-optical-depth.ts, A30).
 *
 * Physical accounting (per brief S2, documented approximations):
 *  1. Uncollided radiance uses GEOMETRIC survival exp(-OD): every fibre
 *     crossing is an interception (extinction coefficient kappa = deposited
 *     length*diameter per unit volume, 1/m). This is the Cycles first-event
 *     component measured in A30.
 *  2. The RGB single-scattering albedo omega_c is the Chiang attenuation sum
 *     (Ap_R + Ap_TT + Ap_TRT + Ap_residual) averaged over impact parameter
 *     h in [-1,1] and sin(theta_o) in [-1,1] with the existing
 *     fibre-scattering.ts kernel (white fibre omega = 1 exactly; absorption
 *     sigmaA -> 0 as sigmaA -> inf). It is derived from the shared fibre
 *     material record only — never from a reference image.
 *  3. Per traversed voxel the intercepted fraction is 1-exp(-kappa*h);
 *     the scattered fraction omega_c of the intercepted power is
 *     redistributed ISOTROPICALLY (documented first-experiment
 *     approximation: the forward TT lobe is lumped into the isotropic
 *     source, so deep forward penetration is diffusive here, not ballistic).
 *     Successive orders propagate with the same geometric attenuation.
 *  4. Absorption is the complementary (1-omega_c) fraction. Energy is
 *     accounted per discrete step (see solveMultipleScattering): boundary
 *     injected power == absorbed + escaped + remaining (power the last
 *     order would scatter into a further order) up to floating-point
 *     roundoff, by construction of the cell-step update.
 *  5. The renderer samples the secondary mean radiance J_ind(x) (mean over
 *     the six DO directions of orders >= 1) and evaluates its outgoing
 *     contribution through the shared fibre response: for isotropic
 *     incident radiance the Chiang kernel integrates to sum(Ap), so
 *     Lo_secondary = J_ind * sumAp(fragment). The direct component in the
 *     combined mode is the GEOMETRIC term — the A30 forward approximation
 *     exp(-K*OD) is a labelled control mode only and is never summed with
 *     secondary radiance (that would double-count, A30 finding 2).
 *
 * Grid convention (shared with S1): transport solves on a 10 mm grid
 * coarsened by conservation from the 5 mm density grid both consumers now
 * use. A36 finding (production unchanged): the 10 mm grid's trilinear
 * breakpoints cut a broad false transition across the nurse crown
 * (constant-field control P95 0.288 vs production 2.054; 10 mm phase
 * shifts move the trough). The 5 mm solve passes the crown gate
 * (P95 1.022, energy conserved, detail preserved) but drops Robert's
 * studio whorl region ratioY .80020 -> .79492 (G3 PASS -> FAIL), so the
 * 5 mm default was REJECTED under the pre-registered preservation rule;
 * it remains available via the transport cell/shift options. A34: both
 * grids live in the shared orthonormal physical transport frame
 * (hair-transport-frame.ts) — same origin, spacing, axes and boundary
 * binning in both consumers. kappa is regridded (integral-preserving)
 * whenever a non-default cell/shift is configured.
 *
 * A37 `phase8` candidate (experimental, NOT the default): solve the
 * identical 10 mm transport independently on all eight Cartesian origin
 * phases (0 / -5 mm per axis, conservative regrid of the unchanged fine
 * field each time), then pack the equal-weight mean of the eight
 * trilinear fields onto ONE 5 mm reconstruction lattice whose texel
 * centres are exactly the union of the eight grids' trilinear
 * breakpoints (cell 5 mm, min = fineMin - 2.5 mm, dims = fineDims + 1).
 * On each reconstruction subcell the eight-field mean is trilinear, so
 * one ordinary trilinear texture lookup of the packed field reproduces
 * the eight-field mean on the common physical support (verified to
 * float64 roundoff; half-float encoding error ~1e-4 relative). Outside
 * the fine domain (the 2.5 mm padded shell of the reconstruction rect)
 * the packed field interpolates edge-clamped phase values whereas a
 * direct eight-field sampler returns 0 outside a phase rect — the
 * conventions diverge only there, by design documented in
 * solveSharedTransportField; fragments inside the fine domain (the
 * common support of all eight phase rects) are exact. Default remains
 * `single10` until the A37 acceptance rule passes.
 */
import type { FibreMaterialRecord } from "./fibre-material.js";
import { fibreKernel } from "./fibre-scattering.js";
import type { DensityGridSpec } from "./hair-optical-depth.js";

export type TransportMode = "forward" | "geometric" | "secondary-only" | "combined";

export const TRANSPORT_MODE_IDS: Record<TransportMode, number> = {
  forward: 0,
  geometric: 1,
  "secondary-only": 2,
  combined: 3,
};

export function transportModeId(mode: TransportMode): number {
  const id = TRANSPORT_MODE_IDS[mode];
  if (id === undefined) throw new Error(`multiple scattering: unknown transport mode ${String(mode)} — refusing`);
  return id;
}

export function parseTransportMode(value: unknown): TransportMode {
  if (value === "forward" || value === "geometric" || value === "secondary-only" || value === "combined") return value;
  throw new Error(`multiple scattering: transport mode ${String(value)} unsupported — refusing`);
}

/** DO grid cell (m): 10 mm default (A36 5 mm candidate rejected, see header). */
export const TRANSPORT_CELL_M = 0.01;

/** A37 named secondary-reconstruction modes. `single10` is the retained
 * production default; `single5` is the rejected A36 refinement control;
 * `phase8` is the eight-phase packed candidate (see header). */
export type TransportReconstructionMode = "single10" | "single5" | "phase8";

export const TRANSPORT_RECONSTRUCTION_MODES: readonly TransportReconstructionMode[] = ["single10", "single5", "phase8"];

export function parseTransportReconstructionMode(value: unknown): TransportReconstructionMode {
  if (value === "single10" || value === "single5" || value === "phase8") return value;
  throw new Error(`multiple scattering: transport reconstruction mode ${String(value)} unsupported — refusing`);
}

/** A37 phase8: coarse DO cell and fine density cell the packing assumes. */
export const PHASE8_COARSE_CELL_M = 0.01;
export const PHASE8_FINE_CELL_M = 0.005;

/** A37: the eight Cartesian phase origins (m, relative to the fine-grid
 * origin), deterministic order: bit0=-5mm X, bit1=-5mm Y, bit2=-5mm Z. */
export const PHASE8_SHIFTS_M: readonly (readonly [number, number, number])[] = [
  [0, 0, 0], [-0.005, 0, 0], [0, -0.005, 0], [-0.005, -0.005, 0],
  [0, 0, -0.005], [-0.005, 0, -0.005], [0, -0.005, -0.005], [-0.005, -0.005, -0.005],
];
/**
 * Common scattering-order count for both consumers. A31 diagnostic on the
 * frozen grooms: order means decay geometrically (~0.75x/order); at order 8
 * the increment is still ~3.6% of the cumulative secondary mean, at order
 * 12 the estimated tail is ~3% — 12 is the common count (cost ~60 ms).
 */
export const DEFAULT_TRANSPORT_ORDERS = 12;

/**
 * DO axis directions TOWARD their sources, in boundary-array order:
 * +X, -X, +Y, -Y, +Z, -Z (grid frame). Propagation enters at the source-side
 * face and traverses opposite each direction (A33 B1).
 */
export const TRANSPORT_DIRECTIONS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
];

const OMEGA_BIN = (4 * Math.PI) / 6; // solid angle per DO direction

function fail(message: string): never {
  throw new Error(`multiple scattering: ${message}`);
}

function assertRgb(v: readonly number[], label: string, nonNegative: boolean): void {
  if (v.length !== 3) fail(`${label} needs 3 channels`);
  for (let c = 0; c < 3; c++) {
    const x = v[c] as number;
    if (!Number.isFinite(x)) fail(`${label}[${c}] is not finite (${String(x)})`);
    if (nonNegative && x < 0) fail(`${label}[${c}] is negative (${String(x)})`);
  }
}

export type MaterialForAlbedo = Pick<FibreMaterialRecord, "absorptionSigmaA" | "ior" | "cuticleTiltRad" | "longitudinalVariance" | "azimuthalScale">;

/**
 * RGB single-scattering albedo: Chiang lobe attenuations Ap summed and
 * averaged over h and sin(theta_o) (deterministic midpoint quadrature).
 * With transmission off only the reflection lobe contributes (the
 * `transmission` ablation control of both consumers).
 */
export function singleScatteringAlbedo(material: MaterialForAlbedo, opts?: { transmissionOn?: boolean | undefined }): [number, number, number] {
  assertRgb(material.absorptionSigmaA, "sigmaA", true);
  if (!Number.isFinite(material.ior) || !(material.ior > 1)) fail(`ior ${String(material.ior)} must be > 1`);
  const transmissionOn = opts?.transmissionOn !== false;
  const nH = 8, nS = 8;
  const acc: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < nS; i++) {
    const sinO = -1 + (2 * (i + 0.5)) / nS;
    for (let j = 0; j < nH; j++) {
      const h = -1 + (2 * (j + 0.5)) / nH;
      const k = fibreKernel({
        sigmaA: material.absorptionSigmaA, ior: material.ior, tiltRad: material.cuticleTiltRad,
        longitudinalVariance: material.longitudinalVariance, azimuthalScale: material.azimuthalScale,
        sinThetaO: sinO, h, sinThetaI: 0, psiI: 0, transmissionOn,
      });
      const lobes = transmissionOn ? k.attenuation : [k.attenuation[0]];
      for (const ap of lobes) for (let c = 0; c < 3; c++) acc[c] = (acc[c] as number) + (ap[c] as number);
    }
  }
  const n = nS * nH;
  const out = acc.map((v) => Math.min(1, Math.max(0, v / n))) as [number, number, number];
  for (let c = 0; c < 3; c++) if (!Number.isFinite(out[c] as number)) fail("albedo is not finite");
  return out;
}

/**
 * Bin directional samples (dirs + RGB weights summing to the sphere integral
 * of radiance, e.g. buildEnvDirectionSamples weightsRgb) onto the six DO
 * axes by nearest axis. Bin radiance = bin integral / bin solid angle.
 */
export function binDirectionalSamplesToAxes(
  dirs: Float32Array, weightsRgb: Float32Array, count: number,
): [number, number, number][] {
  if (!Number.isInteger(count) || count < 0) fail(`sample count ${String(count)} invalid`);
  if (dirs.length < count * 3 || weightsRgb.length < count * 3) fail("sample arrays shorter than count*3");
  const sums: [number, number, number][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let s = 0; s < count; s++) {
    const dx = dirs[s * 3] as number, dy = dirs[s * 3 + 1] as number, dz = dirs[s * 3 + 2] as number;
    if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) fail(`sample ${s} direction not finite`);
    let bin = 0, best = -Infinity;
    const comps = [dx, -dx, dy, -dy, dz, -dz];
    for (let b = 0; b < 6; b++) if ((comps[b] as number) > best) { best = comps[b] as number; bin = b; }
    for (let c = 0; c < 3; c++) {
      const w = weightsRgb[s * 3 + c] as number;
      if (!Number.isFinite(w) || w < 0) fail(`sample ${s} weight[${c}] ${String(w)} invalid`);
      (sums[bin] as number[])[c] = ((sums[bin] as number[])[c] as number) + w;
    }
  }
  return sums.map((s) => s.map((v) => v / OMEGA_BIN) as [number, number, number]);
}

/**
 * Average (integral-preserving) a kappa field onto a cubic grid at
 * `targetCellM` whose origin is the fine origin + `originShiftM` (A36:
 * grid-phase experiments shift by −5 mm on one or more axes; the domain
 * is padded so every fine cell centre stays inside). Each fine cell's
 * mass kappa*cell^3 is assigned wholly to the coarse cell containing
 * its centre (the A34 coarsening rule), so integrated extinction is
 * conserved exactly (up to float roundoff) at any target cell/shift.
 * `coarsenKappaField` is the shift-0 case with the pre-A36 identity
 * shortcut when the target is not coarser than the fine grid.
 */
export function regridKappaField(
  kappa: Float32Array, grid: DensityGridSpec, targetCellM: number,
  originShiftM: readonly [number, number, number] = [0, 0, 0],
): { kappa: Float32Array; grid: DensityGridSpec } {
  if (!Number.isFinite(targetCellM) || !(targetCellM > 0)) fail(`target cell ${String(targetCellM)} invalid`);
  if (grid.nx * grid.ny * grid.nz !== kappa.length) fail(`kappa length ${kappa.length} != grid cells ${grid.nx * grid.ny * grid.nz}`);
  for (let a = 0; a < 3; a++) {
    if (!Number.isFinite(originShiftM[a] as number)) fail(`origin shift[${a}] ${String(originShiftM[a])} invalid`);
  }
  if (targetCellM <= grid.cell * 1.000001 && originShiftM.every((v) => v === 0)) {
    return { kappa: Float32Array.from(kappa), grid: { min: [...grid.min] as [number, number, number], cell: grid.cell, nx: grid.nx, ny: grid.ny, nz: grid.nz } };
  }
  const [minX, minY, minZ] = grid.min;
  const newMin: [number, number, number] = [
    minX + (originShiftM[0] as number), minY + (originShiftM[1] as number), minZ + (originShiftM[2] as number),
  ];
  const spanX = grid.nx * grid.cell - (originShiftM[0] as number);
  const spanY = grid.ny * grid.cell - (originShiftM[1] as number);
  const spanZ = grid.nz * grid.cell - (originShiftM[2] as number);
  if (!(spanX > 0) || !(spanY > 0) || !(spanZ > 0)) fail(`origin shift ${originShiftM.join(",")} does not fit inside the fine domain — refusing`);
  const nx = Math.max(1, Math.ceil(spanX / targetCellM));
  const ny = Math.max(1, Math.ceil(spanY / targetCellM));
  const nz = Math.max(1, Math.ceil(spanZ / targetCellM));
  const out = new Float32Array(nx * ny * nz);
  const vf = grid.cell ** 3;
  const vc = targetCellM ** 3;
  for (let z = 0; z < grid.nz; z++) for (let y = 0; y < grid.ny; y++) for (let x = 0; x < grid.nx; x++) {
    const idx = (z * grid.ny + y) * grid.nx + x;
    const k = kappa[idx] as number;
    if (!(k > 0)) continue;
    const cx = minX + (x + 0.5) * grid.cell, cy = minY + (y + 0.5) * grid.cell, cz = minZ + (z + 0.5) * grid.cell;
    const ix = Math.floor((cx - (newMin[0] as number)) / targetCellM);
    const iy = Math.floor((cy - (newMin[1] as number)) / targetCellM);
    const iz = Math.floor((cz - (newMin[2] as number)) / targetCellM);
    if (ix < 0 || iy < 0 || iz < 0 || ix >= nx || iy >= ny || iz >= nz) {
      fail(`fine cell centre (${cx},${cy},${cz}) fell outside the regridded domain — refusing to clamp dropped extinction`);
    }
    const oi = (iz * ny + iy) * nx + ix;
    out[oi] = (out[oi] as number) + (k * vf) / vc;
  }
  return { kappa: out, grid: { min: newMin, cell: targetCellM, nx, ny, nz } };
}

/** Average (integral-preserving) a kappa field onto a coarser cubic grid, same origin. */
export function coarsenKappaField(
  kappa: Float32Array, grid: DensityGridSpec, targetCellM: number,
): { kappa: Float32Array; grid: DensityGridSpec } {
  return regridKappaField(kappa, grid, targetCellM, [0, 0, 0]);
}

export type TransportEnergy = {
  /** Boundary power entering the domain (uncollided order only), per channel. */
  injected: [number, number, number];
  absorbed: [number, number, number];
  escaped: [number, number, number];
  /** Power the last computed order would scatter into a further order. */
  remaining: [number, number, number];
  /** injected - (absorbed + escaped + remaining); 0 up to roundoff. */
  residual: [number, number, number];
};

export type TransportOrderStat = {
  order: number;
  /** Mean over cells of this order's mean radiance J_order. */
  meanRadiance: [number, number, number];
  maxRadiance: [number, number, number];
  /** Power scattered from the previous order into this order (0 for order 0). */
  generatedPower: [number, number, number];
};

export type TransportField = {
  kappa: Float32Array;
  grid: DensityGridSpec;
  /** Mean secondary radiance (orders >= 1), RGB per cell. The shader field. */
  indirectMean: Float32Array;
  /** Mean uncollided (geometric) radiance, RGB per cell. Diagnostic. */
  uncollidedMean: Float32Array;
  /** uncollidedMean + indirectMean. */
  totalMean: Float32Array;
  albedo: [number, number, number];
  orders: number;
  energy: TransportEnergy;
  orderStats: TransportOrderStat[];
  stats: {
    cells: number;
    nonzeroDensityCells: number;
    /** Integral of kappa over the grid volume (sum kappa * cell^3). */
    integratedKappaVolume: number;
    indirectMeanMax: number;
    indirectMeanY: number;
    elapsedMs: number;
  };
  directionalUncollided?: Float32Array[] | undefined;
  directionalSecondary?: Float32Array[] | undefined;
};

export type SolveTransportArgs = {
  densityKappa: Float32Array;
  grid: DensityGridSpec;
  boundaryRadianceAxes: ReadonlyArray<readonly [number, number, number]>;
  /** Explicit albedo override (unit tests / convergence fixtures); else derived from `material`. */
  albedo?: readonly [number, number, number] | undefined;
  material?: MaterialForAlbedo | undefined;
  transmissionOn?: boolean | undefined;
  orders?: number | undefined;
  retainDirections?: boolean | undefined;
};

/**
 * Cell-step discrete-ordinates solve. Radiance L_d(cell) is the value at the
 * cell's DOWNSTREAM face along direction d:
 *   L_exit = L_enter * exp(-kappa*h) + S * (1-exp(-kappa*h))/kappa,
 * with L_enter the upstream neighbour's exit value (or the boundary
 * radiance on the first cell), S the isotropic source radiance per unit
 * length at the cell (0 for the uncollided order). Per step the extinction
 * integral EI = S*h + L_enter - L_exit (exact for the step ODE) splits into
 * absorbed (1-omega) and scattered-into-next-order (omega) fractions; with
 * OMEGA_BIN-weighted face fluxes this telescopes exactly (see header).
 */
export function solveMultipleScattering(args: SolveTransportArgs): TransportField {
  const t0 = performance.now();
  const { grid, densityKappa: kappa } = args;
  const cells = grid.nx * grid.ny * grid.nz;
  if (cells !== kappa.length) fail(`kappa length ${kappa.length} != grid cells ${cells}`);
  if (!Number.isFinite(grid.cell) || !(grid.cell > 0)) fail(`grid cell ${String(grid.cell)} invalid`);
  for (let i = 0; i < cells; i++) {
    const k = kappa[i] as number;
    if (!Number.isFinite(k) || k < 0) fail(`kappa[${i}]=${String(k)} invalid`);
  }
  if (args.boundaryRadianceAxes.length !== 6) fail("boundary radiance needs exactly 6 axis entries (+X,-X,+Y,-Y,+Z,-Z)");
  const boundary: [number, number, number][] = args.boundaryRadianceAxes.map((v, d) => {
    assertRgb(v, `boundary[${d}]`, true);
    return [v[0] as number, v[1] as number, v[2] as number];
  });
  let albedo: [number, number, number];
  if (args.albedo !== undefined) {
    assertRgb(args.albedo, "albedo", true);
    for (let c = 0; c < 3; c++) if ((args.albedo[c] as number) > 1) fail(`albedo[${c}] > 1 — refusing energy creation`);
    albedo = [args.albedo[0] as number, args.albedo[1] as number, args.albedo[2] as number];
  } else if (args.material) {
    albedo = singleScatteringAlbedo(args.material, { transmissionOn: args.transmissionOn });
  } else {
    fail("solveMultipleScattering needs either albedo or material");
  }
  const orders = args.orders ?? DEFAULT_TRANSPORT_ORDERS;
  if (!Number.isInteger(orders) || orders < 0 || orders > 64) fail(`orders ${String(orders)} invalid (0..64)`);

  const h = grid.cell;
  const faceArea = h * h;
  const binFlux = OMEGA_BIN * faceArea; // power per unit radiance through one cell face
  const { nx, ny, nz } = grid;

  const uncollidedMean = new Float32Array(cells * 3);
  const indirectMean = new Float32Array(cells * 3);
  const dirUncollided: Float32Array[] | undefined = args.retainDirections ? [] : undefined;
  const dirSecondary: Float32Array[] | undefined = args.retainDirections ? TRANSPORT_DIRECTIONS.map(() => new Float32Array(cells * 3)) : undefined;
  const orderStats: TransportOrderStat[] = [];
  const energy: TransportEnergy = {
    injected: [0, 0, 0], absorbed: [0, 0, 0], escaped: [0, 0, 0], remaining: [0, 0, 0], residual: [0, 0, 0],
  };

  const ldir = new Float32Array(cells * 3);
  let lastScatteredNext: [number, number, number] = [0, 0, 0];

  // Sweep one direction. `source` is S (radiance/length) per cell or null.
  // Accumulates into energy.absorbed/escaped (and injected when boundaryIn
  // is the domain boundary of the uncollided order, marked by countInjected).
  // Returns generated power for this direction.
  const sweep = (
    dir: number, source: Float32Array | null, boundaryIn: readonly [number, number, number],
    countInjected: boolean, out: Float32Array, eiAccum: Float32Array,
  ): [number, number, number] => {
    const generated: [number, number, number] = [0, 0, 0];
    const step = (idx: number, enter: [number, number, number]): [number, number, number] => {
      const k = kappa[idx] as number;
      const tau = k * h;
      const trans = Math.exp(-tau);
      const exit: [number, number, number] = [0, 0, 0];
      for (let c = 0; c < 3; c++) {
        const s = source ? (source[idx * 3 + c] as number) : 0;
        const e = enter[c] as number;
        const xo = e * trans + (k > 0 ? (s * (1 - trans)) / k : s * h);
        exit[c] = xo;
        const ei = s * h + e - xo;
        if (!Number.isFinite(xo) || !Number.isFinite(ei)) fail(`non-finite radiance at cell ${idx} dir ${dir}`);
        if (ei < 0) {
          if (ei < -1e-9 * Math.max(1, Math.abs(e), Math.abs(s * h))) fail(`negative extinction integral ${ei} at cell ${idx}`);
        }
        const w = binFlux * Math.max(ei, 0);
        (energy.absorbed[c] as number) += (1 - (albedo[c] as number)) * w;
        generated[c] = (generated[c] as number) + w * (albedo[c] as number); // scattered-into-next-order power
        eiAccum[idx * 3 + c] = (eiAccum[idx * 3 + c] as number) + Math.max(ei, 0);
        out[idx * 3 + c] = xo;
      }
      return exit;
    };
    // NOTE generated[] above accumulates omega*EI*binFlux per step — that is
    // the power THIS order's field scatters into the next order. The caller
    // reads it as lastScatteredNext; it is NOT the source power of this
    // order (which the caller computes from the previous field directly).
    const enterRow = (): [number, number, number] => {
      if (countInjected) for (let c = 0; c < 3; c++) (energy.injected[c] as number) += binFlux * (boundaryIn[c] as number);
      return [boundaryIn[0] as number, boundaryIn[1] as number, boundaryIn[2] as number];
    };
    const finishRow = (exit: [number, number, number]): void => {
      for (let c = 0; c < 3; c++) (energy.escaped[c] as number) += binFlux * (exit[c] as number);
    };
    let lastExit: [number, number, number] = [0, 0, 0];
    // A33 B1: boundary/direction axes point TOWARD their sources (hdri-scan
    // sample dirs, collectSceneBoundary impulses). Propagation therefore
    // enters at the face on the source side and traverses AWAY from it:
    // +X enters at max X, -X at min X, etc. (pre-A33 sweeps entered at the
    // opposite face, mirroring the illumination; energy still balanced).
    if (dir === 0 || dir === 1) {
      const xs = dir === 0 ? Array.from({ length: nx }, (_, i) => nx - 1 - i) : Array.from({ length: nx }, (_, i) => i);
      for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) {
        let enter = enterRow();
        for (const x of xs) enter = step((z * ny + y) * nx + x, enter);
        finishRow(enter); lastExit = enter;
      }
    } else if (dir === 2 || dir === 3) {
      const ys = dir === 2 ? Array.from({ length: ny }, (_, i) => ny - 1 - i) : Array.from({ length: ny }, (_, i) => i);
      for (let z = 0; z < nz; z++) for (let x = 0; x < nx; x++) {
        let enter = enterRow();
        for (const y of ys) enter = step((z * ny + y) * nx + x, enter);
        finishRow(enter); lastExit = enter;
      }
    } else {
      const zs = dir === 4 ? Array.from({ length: nz }, (_, i) => nz - 1 - i) : Array.from({ length: nz }, (_, i) => i);
      for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        let enter = enterRow();
        for (const z of zs) enter = step((z * ny + y) * nx + x, enter);
        finishRow(enter); lastExit = enter;
      }
    }
    void lastExit;
    return generated;
  };

  const meanOfDirs = (dirsAcc: Float32Array[]): Float32Array => {
    const mean = new Float32Array(cells * 3);
    for (const darr of dirsAcc) for (let i = 0; i < cells * 3; i++) mean[i] = (mean[i] as number) + (darr[i] as number) / 6;
    return mean;
  };
  // Cell-average mean radiance: for kappa>0 the exact step integral gives
  // <L>_cell = EI/(kappa*h) per direction (this is what makes the source
  // power of the next order exactly the scattered power of this order);
  // for kappa=0 radiance is constant along the step, so the exit mean is
  // the cell average. This field is both the next-order source fluence and
  // the shader indirect field.
  const cellAvgMean = (eiAccum: Float32Array, dirsAcc: Float32Array[]): Float32Array => {
    const exitMean = meanOfDirs(dirsAcc);
    const mean = new Float32Array(cells * 3);
    for (let i = 0; i < cells; i++) {
      const k = kappa[i] as number;
      for (let c = 0; c < 3; c++) {
        mean[i * 3 + c] = k > 0
          ? (eiAccum[i * 3 + c] as number) / (6 * k * h)
          : (exitMean[i * 3 + c] as number);
      }
    }
    return mean;
  };
  const statsOf = (mean: Float32Array): { mean: [number, number, number]; max: [number, number, number] } => {
    const m: [number, number, number] = [0, 0, 0];
    const mx: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < cells; i++) for (let c = 0; c < 3; c++) {
      const v = mean[i * 3 + c] as number;
      m[c] = (m[c] as number) + v / Math.max(1, cells);
      if (v > (mx[c] as number)) mx[c] = v;
    }
    return { mean: m, max: mx };
  };

  // Order 0: uncollided (geometric) propagation of the boundary field.
  {
    const dirArrays: Float32Array[] = [];
    const eiAccum = new Float32Array(cells * 3);
    const scatteredNext: [number, number, number] = [0, 0, 0];
    for (let d = 0; d < 6; d++) {
      const gen = sweep(d, null, boundary[d] as [number, number, number], true, ldir, eiAccum);
      for (let c = 0; c < 3; c++) scatteredNext[c] = (scatteredNext[c] as number) + (gen[c] as number);
      const copy = Float32Array.from(ldir);
      dirArrays.push(copy);
      if (dirUncollided) dirUncollided.push(copy);
    }
    const mean = cellAvgMean(eiAccum, dirArrays);
    uncollidedMean.set(mean);
    const st = statsOf(mean);
    orderStats.push({ order: 0, meanRadiance: st.mean, maxRadiance: st.max, generatedPower: [0, 0, 0] });
    lastScatteredNext = scatteredNext;
  }

  // Orders 1..N: isotropic redistribution of the previous order's mean field.
  let prevMean: Float32Array = uncollidedMean;
  for (let order = 1; order <= orders; order++) {
    const source = new Float32Array(cells * 3);
    const generatedSrc: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < cells; i++) {
      const k = kappa[i] as number;
      if (!(k > 0)) continue;
      for (let c = 0; c < 3; c++) {
        const s = (albedo[c] as number) * k * (prevMean[i * 3 + c] as number);
        source[i * 3 + c] = s;
        generatedSrc[c] = (generatedSrc[c] as number) + 4 * Math.PI * s * (h ** 3);
      }
    }
    const dirArrays: Float32Array[] = [];
    const eiAccum = new Float32Array(cells * 3);
    const scatteredNext: [number, number, number] = [0, 0, 0];
    for (let d = 0; d < 6; d++) {
      const gen = sweep(d, source, [0, 0, 0], false, ldir, eiAccum);
      for (let c = 0; c < 3; c++) scatteredNext[c] = (scatteredNext[c] as number) + (gen[c] as number);
      dirArrays.push(Float32Array.from(ldir));
      if (dirSecondary) {
        for (let i = 0; i < cells * 3; i++) (dirSecondary[d] as Float32Array)[i] = ((dirSecondary[d] as Float32Array)[i] as number) + (ldir[i] as number);
      }
    }
    const mean = cellAvgMean(eiAccum, dirArrays);
    for (let i = 0; i < cells * 3; i++) indirectMean[i] = (indirectMean[i] as number) + (mean[i] as number);
    const st = statsOf(mean);
    orderStats.push({ order, meanRadiance: st.mean, maxRadiance: st.max, generatedPower: generatedSrc });
    prevMean = mean;
    lastScatteredNext = scatteredNext;
  }

  energy.remaining = [...lastScatteredNext] as [number, number, number];
  for (let c = 0; c < 3; c++) {
    energy.residual[c] = (energy.injected[c] as number)
      - ((energy.absorbed[c] as number) + (energy.escaped[c] as number) + (energy.remaining[c] as number));
  }
  const totalMean = new Float32Array(cells * 3);
  for (let i = 0; i < cells * 3; i++) totalMean[i] = (uncollidedMean[i] as number) + (indirectMean[i] as number);

  let nonzero = 0, intKappaVol = 0, indMax = 0, indMeanY = 0;
  const vol = h ** 3;
  for (let i = 0; i < cells; i++) {
    if ((kappa[i] as number) > 0) nonzero++;
    intKappaVol += (kappa[i] as number) * vol;
    const y = 0.2126 * (indirectMean[i * 3] as number) + 0.7152 * (indirectMean[i * 3 + 1] as number) + 0.0722 * (indirectMean[i * 3 + 2] as number);
    indMeanY += y / Math.max(1, cells);
    if (y > indMax) indMax = y;
  }

  return {
    kappa: Float32Array.from(kappa),
    grid: { min: [...grid.min] as [number, number, number], cell: h, nx, ny, nz },
    indirectMean, uncollidedMean, totalMean,
    albedo: [...albedo] as [number, number, number],
    orders,
    energy, orderStats,
    stats: {
      cells, nonzeroDensityCells: nonzero, integratedKappaVolume: intKappaVol,
      indirectMeanMax: indMax, indirectMeanY: indMeanY, elapsedMs: performance.now() - t0,
    },
    directionalUncollided: dirUncollided,
    directionalSecondary: dirSecondary,
  };
}

/** CPU trilinear sample of a transport mean field (matches the GL Linear texture). */
export function sampleTransportMeanAt(field: TransportField, values: Float32Array, pos: readonly [number, number, number]): [number, number, number] {
  const { grid } = field;
  const dims = [grid.nx, grid.ny, grid.nz];
  const uvw = [0, 1, 2].map((a) => ((pos[a] as number) - (grid.min[a] as number)) / (grid.cell * (dims[a] as number)));
  if (uvw.some((v) => v < 0 || v > 1)) return [0, 0, 0];
  const coords = uvw.map((v, a) => Math.min(Math.max(v * (dims[a] as number) - 0.5, 0), (dims[a] as number) - 1));
  const lo = coords.map((c) => Math.floor(c));
  const frac = coords.map((c, a) => (dims[a] as number > 1 ? c - (lo[a] as number) : 0));
  const out: [number, number, number] = [0, 0, 0];
  for (let dzI = 0; dzI <= 1; dzI++) for (let dyI = 0; dyI <= 1; dyI++) for (let dxI = 0; dxI <= 1; dxI++) {
    const ix = Math.min((dims[0] as number) - 1, (lo[0] as number) + dxI);
    const iy = Math.min((dims[1] as number) - 1, (lo[1] as number) + dyI);
    const iz = Math.min((dims[2] as number) - 1, (lo[2] as number) + dzI);
    const w = (dxI ? (frac[0] as number) : 1 - (frac[0] as number))
      * (dyI ? (frac[1] as number) : 1 - (frac[1] as number))
      * (dzI ? (frac[2] as number) : 1 - (frac[2] as number));
    if (!(w > 0)) continue;
    const idx = ((iz * (dims[1] as number) + iy) * (dims[0] as number) + ix) * 3;
    for (let c = 0; c < 3; c++) out[c] = (out[c] as number) + w * (values[idx + c] as number);
  }
  return out;
}

/** A37 per-phase accounting for one independent 10 mm solve. */
export type TransportPhaseAccount = {
  index: number;
  shiftM: [number, number, number];
  grid: DensityGridSpec;
  integratedKappaVolume: number;
  integratedKappaRelErrVsFine: number;
  energy: TransportEnergy;
  energyImbalanceRel: [number, number, number];
  energyImbalanceMaxRel: number;
  indirectMeanY: number;
  elapsedMs: number;
};

/** A37 shared output field: the texture-ready indirect field plus the
 * accounting both advanced consumers report. For `phase8`, `grid` is the
 * 5 mm reconstruction lattice and `energy`/`orderStats` are equal-weight
 * means of the eight phase values (each phase is also reported
 * separately in `phases`; padded phase domains differ, so the
 * weighted-mean injected power averages eight face counts). */
export type SharedTransportField = {
  mode: TransportReconstructionMode;
  /** Effective origin shift (single) / phase anchor (phase8), metres. */
  originShiftM: [number, number, number];
  grid: DensityGridSpec;
  indirectMean: Float32Array;
  uncollidedMean: Float32Array;
  totalMean: Float32Array;
  albedo: [number, number, number];
  orders: number;
  energy: TransportEnergy;
  orderStats: TransportOrderStat[];
  phases: TransportPhaseAccount[];
  integratedKappaVolume: number;
  integratedKappaRelErrVsFine: number;
  constantIndirectRgbFromField: [number, number, number] | null;
  stats: {
    cells: number;
    nonzeroDensityCellsWeightedMean: number;
    integratedKappaVolume: number;
    indirectMeanY: number;
    indirectMeanMax: number;
    elapsedMs: number;
  };
};

export type SolveSharedTransportArgs = {
  densityKappa: Float32Array;
  grid: DensityGridSpec;
  boundaryRadianceAxes: ReadonlyArray<readonly [number, number, number]>;
  albedo?: readonly [number, number, number] | undefined;
  material?: MaterialForAlbedo | undefined;
  transmissionOn?: boolean | undefined;
  orders?: number | undefined;
  reconstructionMode?: TransportReconstructionMode | undefined;
  cellM?: number | undefined;
  /** Single modes: DO origin shift. Phase8: anchor shift added to every
   * phase origin (each component 0, -5mm or -10mm); the reconstruction
   * lattice is anchor-invariant (the anchor permutes the same family). */
  originShiftM?: readonly [number, number, number] | undefined;
};

function energyImbalanceRel(e: TransportEnergy): [number, number, number] {
  return [0, 1, 2].map((c) => {
    const inj = Math.abs(e.injected[c] as number);
    return inj > 0 ? Math.abs(e.residual[c] as number) / inj : Math.abs(e.residual[c] as number);
  }) as [number, number, number];
}

function meanOverNonzeroCells(field: TransportField): [number, number, number] | null {
  const acc: [number, number, number] = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < field.kappa.length; i++) {
    if (!((field.kappa[i] as number) > 0)) continue;
    n++;
    for (let c = 0; c < 3; c++) acc[c] = (acc[c] as number) + (field.indirectMean[i * 3 + c] as number);
  }
  return n > 0 ? [acc[0] / n, acc[1] / n, acc[2] / n] : null;
}

/** Trilinear phase sample used ONLY to pack reconstruction centres.
 * Every recon centre lies inside every phase rect mathematically, so
 * uvw is clamped to [0,1] instead of the production sampler's
 * zero-outside rule: computing a centre as (min-2.5mm)+2.5mm can land
 * an epsilon outside a phase rect in floating point, which would
 * otherwise zero half the phases on min-face texels. Inside a rect
 * (the common support) this sampler is identical to
 * sampleTransportMeanAt. */
function samplePhaseCentre(field: TransportField, values: Float32Array, pos: readonly [number, number, number]): [number, number, number] {
  const { grid } = field;
  const dims = [grid.nx, grid.ny, grid.nz];
  const uvw = [0, 1, 2].map((a) => Math.min(1, Math.max(0, ((pos[a] as number) - (grid.min[a] as number)) / (grid.cell * (dims[a] as number)))));
  const coords = uvw.map((v, a) => Math.min(Math.max(v * (dims[a] as number) - 0.5, 0), (dims[a] as number) - 1));
  const lo = coords.map((c) => Math.floor(c));
  const frac = coords.map((c, a) => (dims[a] as number > 1 ? c - (lo[a] as number) : 0));
  const out: [number, number, number] = [0, 0, 0];
  for (let dzI = 0; dzI <= 1; dzI++) for (let dyI = 0; dyI <= 1; dyI++) for (let dxI = 0; dxI <= 1; dxI++) {
    const ix = Math.min((dims[0] as number) - 1, (lo[0] as number) + dxI);
    const iy = Math.min((dims[1] as number) - 1, (lo[1] as number) + dyI);
    const iz = Math.min((dims[2] as number) - 1, (lo[2] as number) + dzI);
    const w = (dxI ? (frac[0] as number) : 1 - (frac[0] as number))
      * (dyI ? (frac[1] as number) : 1 - (frac[1] as number))
      * (dzI ? (frac[2] as number) : 1 - (frac[2] as number));
    if (!(w > 0)) continue;
    const idx = ((iz * (dims[1] as number) + iy) * (dims[0] as number) + ix) * 3;
    for (let c = 0; c < 3; c++) out[c] = (out[c] as number) + w * (values[idx + c] as number);
  }
  return out;
}

function integratedKappaVolumeOf(kappa: Float32Array, cell: number): number {
  let s = 0;
  for (let i = 0; i < kappa.length; i++) s += kappa[i] as number;
  return s * cell ** 3;
}

/**
 * A37 S1: the ONE shared secondary-reconstruction entry used by both
 * advanced consumers. `single10`/`single5` are the existing single
 * conservative-regrid solves (same regrid, solver, boundary/material/
 * orders as the pre-A37 path). `phase8` regrids the unchanged fine
 * field to 10 mm on each of the eight phase origins, solves
 * independently (temporary phase arrays are released between phases;
 * only the float64 accumulator and final packed field persist), and
 * packs the equal-weight mean of the phase fields sampled at every
 * reconstruction-lattice centre. Consumers encode the returned float32
 * field once (no per-phase quantisation).
 *
 * Padded-boundary convention (common support = fine domain): the
 * reconstruction rect extends 2.5 mm beyond the fine domain per side.
 * Inside the fine domain, trilinear sampling of the packed field equals
 * the mean of the eight `sampleTransportMeanAt` phase samplers (0
 * outside a phase rect, edge-clamped inside it) up to float roundoff.
 * In the outer 2.5 mm shell the packed sampler interpolates edge
 * centres formed with those samplers, while a direct eight-field
 * sampler zeroes a phase outside its rect — divergence only there.
 * Outside the reconstruction rect both return 0.
 */
export function solveSharedTransportField(args: SolveSharedTransportArgs): SharedTransportField {
  const t0 = performance.now();
  const { grid: fineGrid, densityKappa: kappaFine } = args;
  if (fineGrid.nx * fineGrid.ny * fineGrid.nz !== kappaFine.length) {
    fail(`fine kappa length ${kappaFine.length} != grid cells ${fineGrid.nx * fineGrid.ny * fineGrid.nz}`);
  }
  if (!Number.isFinite(fineGrid.cell) || !(fineGrid.cell > 0)) fail(`fine grid cell ${String(fineGrid.cell)} invalid`);
  const mode: TransportReconstructionMode = args.reconstructionMode
    ?? (args.cellM !== undefined && Math.abs(args.cellM - PHASE8_FINE_CELL_M) < 1e-12 ? "single5" : "single10");
  const shift: [number, number, number] = [
    args.originShiftM?.[0] ?? 0, args.originShiftM?.[1] ?? 0, args.originShiftM?.[2] ?? 0,
  ];
  for (let a = 0; a < 3; a++) if (!Number.isFinite(shift[a] as number)) fail(`originShiftM[${a}] invalid`);
  const intFine = integratedKappaVolumeOf(kappaFine, fineGrid.cell);
  const relErr = (v: number): number => (intFine > 0 ? Math.abs(v - intFine) / intFine : Math.abs(v));
  const solveArgs = (kappa: Float32Array, grid: DensityGridSpec) => ({
    densityKappa: kappa, grid, boundaryRadianceAxes: args.boundaryRadianceAxes,
    albedo: args.albedo, material: args.material, transmissionOn: args.transmissionOn, orders: args.orders,
  });

  if (mode !== "phase8") {
    const wantCell = mode === "single5" ? PHASE8_FINE_CELL_M : PHASE8_COARSE_CELL_M;
    if (args.cellM !== undefined && Math.abs(args.cellM - wantCell) > 1e-12) {
      fail(`reconstruction mode ${mode} refuses cellM ${args.cellM} (want ${wantCell}) — refusing a misnamed grid`);
    }
    const coarse = regridKappaField(kappaFine, fineGrid, wantCell, shift);
    const field = solveMultipleScattering(solveArgs(coarse.kappa, coarse.grid));
    const imb = energyImbalanceRel(field.energy);
    if (Math.max(...imb) > 0.01) fail(`single-mode energy imbalance ${Math.max(...imb)} > 1% — refusing`);
    const intK = integratedKappaVolumeOf(coarse.kappa, coarse.grid.cell);
    return {
      mode, originShiftM: [...shift] as [number, number, number], grid: field.grid, indirectMean: field.indirectMean, uncollidedMean: field.uncollidedMean,
      totalMean: field.totalMean, albedo: field.albedo, orders: field.orders, energy: field.energy,
      orderStats: field.orderStats,
      phases: [{
        index: 0, shiftM: [...shift] as [number, number, number], grid: field.grid,
        integratedKappaVolume: intK, integratedKappaRelErrVsFine: relErr(intK),
        energy: field.energy, energyImbalanceRel: imb, energyImbalanceMaxRel: Math.max(...imb),
        indirectMeanY: field.stats.indirectMeanY, elapsedMs: field.stats.elapsedMs,
      }],
      integratedKappaVolume: intK, integratedKappaRelErrVsFine: relErr(intK),
      constantIndirectRgbFromField: meanOverNonzeroCells(field),
      stats: {
        cells: field.stats.cells, nonzeroDensityCellsWeightedMean: field.stats.nonzeroDensityCells,
        integratedKappaVolume: intK, indirectMeanY: field.stats.indirectMeanY,
        indirectMeanMax: field.stats.indirectMeanMax, elapsedMs: performance.now() - t0,
      },
    };
  }

  if (Math.abs(fineGrid.cell - PHASE8_FINE_CELL_M) > 1e-12) {
    fail(`phase8 requires the 5 mm fine density grid (got cell ${fineGrid.cell}) — refusing a packing that is not exact`);
  }
  if (args.cellM !== undefined && Math.abs(args.cellM - PHASE8_COARSE_CELL_M) > 1e-12) {
    fail(`phase8 refuses cellM ${args.cellM} (its phases are 10 mm by construction)`);
  }
  for (let a = 0; a < 3; a++) {
    const v = shift[a] as number;
    const units = v / -PHASE8_FINE_CELL_M;
    if (!Number.isFinite(v) || Math.abs(units - Math.round(units)) > 1e-9 || units < -1e-9 || units > 2 + 1e-9) {
      fail(`phase8 anchor originShiftM[${a}]=${v} must be 0, -5mm or -10mm (permutation of the same phase family) — refusing`);
    }
  }
  const recGrid: DensityGridSpec = {
    min: [(fineGrid.min[0] as number) - PHASE8_FINE_CELL_M / 2, (fineGrid.min[1] as number) - PHASE8_FINE_CELL_M / 2, (fineGrid.min[2] as number) - PHASE8_FINE_CELL_M / 2],
    cell: PHASE8_FINE_CELL_M,
    nx: fineGrid.nx + 1, ny: fineGrid.ny + 1, nz: fineGrid.nz + 1,
  };
  const recCells = recGrid.nx * recGrid.ny * recGrid.nz;
  const accInd = new Float64Array(recCells * 3);
  const accUnc = new Float64Array(recCells * 3);
  const phases: TransportPhaseAccount[] = [];
  const energyMean: TransportEnergy = { injected: [0, 0, 0], absorbed: [0, 0, 0], escaped: [0, 0, 0], remaining: [0, 0, 0], residual: [0, 0, 0] };
  const constAcc: [number, number, number] = [0, 0, 0];
  let constCount = 0;
  let intSum = 0;
  let nonzeroSum = 0;
  let albedoOut: [number, number, number] | null = null;
  let orderStats: TransportOrderStat[] | null = null;

  for (let p = 0; p < 8; p++) {
    const base = PHASE8_SHIFTS_M[p] as readonly [number, number, number];
    const phaseShift: [number, number, number] = [
      (base[0] as number) + (shift[0] as number), (base[1] as number) + (shift[1] as number), (base[2] as number) + (shift[2] as number),
    ];
    const coarse = regridKappaField(kappaFine, fineGrid, PHASE8_COARSE_CELL_M, phaseShift);
    const intK = integratedKappaVolumeOf(coarse.kappa, coarse.grid.cell);
    const err = relErr(intK);
    if (err > 1e-5) fail(`phase8 phase ${p} integrated extinction rel err ${err} > 1e-5 (dropped mass) — refusing`);
    const field = solveMultipleScattering(solveArgs(coarse.kappa, coarse.grid));
    if (albedoOut === null) albedoOut = [...field.albedo] as [number, number, number];
    const imb = energyImbalanceRel(field.energy);
    if (Math.max(...imb) > 0.01) fail(`phase8 phase ${p} energy imbalance ${Math.max(...imb)} > 1% — refusing`);
    for (let i = 0; i < recCells; i++) {
      const ix = i % recGrid.nx;
      const iy = Math.floor(i / recGrid.nx) % recGrid.ny;
      const iz = Math.floor(i / (recGrid.nx * recGrid.ny));
      // Centre positions as fineMin + i*5mm (the exact union breakpoints);
      // samplePhaseCentre clamps uvw so fp-edge centres cannot zero phases.
      const pos: [number, number, number] = [
        (fineGrid.min[0] as number) + ix * PHASE8_FINE_CELL_M,
        (fineGrid.min[1] as number) + iy * PHASE8_FINE_CELL_M,
        (fineGrid.min[2] as number) + iz * PHASE8_FINE_CELL_M,
      ];
      const si = samplePhaseCentre(field, field.indirectMean, pos);
      const su = samplePhaseCentre(field, field.uncollidedMean, pos);
      for (let c = 0; c < 3; c++) {
        accInd[i * 3 + c] = (accInd[i * 3 + c] as number) + (si[c] as number) / 8;
        accUnc[i * 3 + c] = (accUnc[i * 3 + c] as number) + (su[c] as number) / 8;
      }
    }
    const cm = meanOverNonzeroCells(field);
    if (cm) { constCount++; for (let c = 0; c < 3; c++) constAcc[c] = (constAcc[c] as number) + (cm[c] as number); }
    intSum += intK;
    nonzeroSum += field.stats.nonzeroDensityCells;
    for (let c = 0; c < 3; c++) {
      (energyMean.injected as number[])[c] = ((energyMean.injected as number[])[c] as number) + (field.energy.injected[c] as number) / 8;
      (energyMean.absorbed as number[])[c] = ((energyMean.absorbed as number[])[c] as number) + (field.energy.absorbed[c] as number) / 8;
      (energyMean.escaped as number[])[c] = ((energyMean.escaped as number[])[c] as number) + (field.energy.escaped[c] as number) / 8;
      (energyMean.remaining as number[])[c] = ((energyMean.remaining as number[])[c] as number) + (field.energy.remaining[c] as number) / 8;
      (energyMean.residual as number[])[c] = ((energyMean.residual as number[])[c] as number) + (field.energy.residual[c] as number) / 8;
    }
    if (orderStats === null) {
      orderStats = field.orderStats.map((s) => ({
        order: s.order,
        meanRadiance: s.meanRadiance.map((v) => v / 8) as [number, number, number],
        maxRadiance: s.maxRadiance.map((v) => v / 8) as [number, number, number],
        generatedPower: s.generatedPower.map((v) => v / 8) as [number, number, number],
      }));
    } else {
      for (let o = 0; o < orderStats.length; o++) {
        const src = field.orderStats[o] as TransportOrderStat;
        const dst = orderStats[o] as TransportOrderStat;
        for (let c = 0; c < 3; c++) {
          (dst.meanRadiance as number[])[c] = ((dst.meanRadiance as number[])[c] as number) + ((src.meanRadiance[c] as number) / 8);
          (dst.maxRadiance as number[])[c] = ((dst.maxRadiance as number[])[c] as number) + ((src.maxRadiance[c] as number) / 8);
          (dst.generatedPower as number[])[c] = ((dst.generatedPower as number[])[c] as number) + ((src.generatedPower[c] as number) / 8);
        }
      }
    }
    phases.push({
      index: p, shiftM: phaseShift, grid: field.grid,
      integratedKappaVolume: intK, integratedKappaRelErrVsFine: err,
      energy: field.energy, energyImbalanceRel: imb, energyImbalanceMaxRel: Math.max(...imb),
      indirectMeanY: field.stats.indirectMeanY, elapsedMs: field.stats.elapsedMs,
    });
    // field/coarse go out of scope: next phase allocates fresh arrays.
  }
  const indirectMean = new Float32Array(accInd);
  const uncollidedMean = new Float32Array(accUnc);
  const totalMean = new Float32Array(recCells * 3);
  let indMeanY = 0, indMaxY = 0;
  for (let i = 0; i < recCells; i++) {
    for (let c = 0; c < 3; c++) {
      if (!Number.isFinite(indirectMean[i * 3 + c] as number)) fail(`phase8 packed field non-finite at cell ${i}`);
      totalMean[i * 3 + c] = (indirectMean[i * 3 + c] as number) + (uncollidedMean[i * 3 + c] as number);
    }
    const y = 0.2126 * (indirectMean[i * 3] as number) + 0.7152 * (indirectMean[i * 3 + 1] as number) + 0.0722 * (indirectMean[i * 3 + 2] as number);
    indMeanY += y / Math.max(1, recCells);
    if (y > indMaxY) indMaxY = y;
  }
  const intMean = intSum / 8;
  return {
    mode, originShiftM: [...shift] as [number, number, number], grid: recGrid, indirectMean, uncollidedMean, totalMean,
    albedo: albedoOut as [number, number, number],
    orders: args.orders ?? DEFAULT_TRANSPORT_ORDERS,
    energy: energyMean, orderStats: orderStats ?? [],
    phases, integratedKappaVolume: intMean, integratedKappaRelErrVsFine: relErr(intMean),
    constantIndirectRgbFromField: constCount > 0 ? [constAcc[0] / constCount, constAcc[1] / constCount, constAcc[2] / constCount] : null,
    stats: {
      cells: recCells, nonzeroDensityCellsWeightedMean: nonzeroSum / 8,
      integratedKappaVolume: intMean, indirectMeanY: indMeanY, indirectMeanMax: indMaxY,
      elapsedMs: performance.now() - t0,
    },
  };
}

/** CPU trilinear sample of a shared (possibly packed) indirect field. */
export function sampleSharedTransportAt(shared: SharedTransportField, pos: readonly [number, number, number]): [number, number, number] {
  return sampleTransportMeanAt({ grid: shared.grid } as TransportField, shared.indirectMean, pos);
}

/**
 * Cache key for a baked indirect field: guide identity + material + lighting
 * signature + groom transform signature + solver configuration. Any change
 * must rebuild the field (density rebakes recompute and compare this key).
 */
export function transportFieldCacheKey(args: {
  guideSha1: string;
  materialHash: string;
  lightingSignature: string;
  transformSignature: string;
  /** A34: physical transport-frame identity (L2F/singular values). */
  frameSignature?: string | undefined;
  orders?: number | undefined;
  transmissionOn?: boolean | undefined;
  /** A36: DO grid cell (m) and origin shift relative to the fine grid. */
  cellM?: number | undefined;
  originShiftM?: readonly [number, number, number] | undefined;
  /** A37: reconstruction mode (single10/single5/phase8) + phase anchor. */
  reconstructionMode?: TransportReconstructionMode | undefined;
  phaseAnchorShiftM?: readonly [number, number, number] | undefined;
  /** A36 capture-only constant indirect field (RGB), when active. */
  constantIndirectRgb?: readonly [number, number, number] | undefined;
  /**
   * A38: direct-extinction identity. Omitted (scalar production) leaves
   * the key byte-identical to pre-A38; supplied projected4 keys embed the
   * full directExtinctionCacheKey so mode/field order/frame/guide/revision
   * participate in every cache comparison.
   */
  directExtinctionKey?: string | undefined;
}): string {
  if (!args.guideSha1 || !args.materialHash) fail("cache key needs guideSha1 and materialHash");
  const cellM = args.cellM ?? TRANSPORT_CELL_M;
  if (!Number.isFinite(cellM) || !(cellM > 0)) fail(`cache key cellM ${String(args.cellM)} invalid`);
  const reconMode: TransportReconstructionMode = args.reconstructionMode
    ?? (Math.abs(cellM - PHASE8_FINE_CELL_M) < 1e-12 ? "single5" : "single10");
  const anchor = args.phaseAnchorShiftM ?? [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    if (!Number.isFinite(anchor[a] as number)) fail(`cache key phaseAnchorShiftM[${a}] invalid`);
  }
  const shift = args.originShiftM ?? [0, 0, 0];
  for (let a = 0; a < 3; a++) {
    if (!Number.isFinite(shift[a] as number)) fail(`cache key originShiftM[${a}] invalid`);
  }
  const parts = [
    "a34-transport-v3",
    `guide=${args.guideSha1}`,
    `material=${args.materialHash}`,
    `lighting=${args.lightingSignature}`,
    `transform=${args.transformSignature}`,
    `frame=${args.frameSignature ?? "none"}`,
    `orders=${args.orders ?? DEFAULT_TRANSPORT_ORDERS}`,
    `transmission=${args.transmissionOn === false ? 0 : 1}`,
    `cell=${cellM}`,
    `shift=${shift.map((v) => (v as number).toFixed(6)).join(",")}`,
    `recon=${reconMode}`,
    `phases=${reconMode === "phase8" ? "8x10mm@0,-5mm" : "1"}`,
    `anchor=${anchor.map((v) => (v as number).toFixed(6)).join(",")}`,
  ];
  if (args.constantIndirectRgb !== undefined) {
    for (let c = 0; c < 3; c++) {
      if (!Number.isFinite(args.constantIndirectRgb[c] as number) || (args.constantIndirectRgb[c] as number) < 0) {
        fail(`cache key constantIndirectRgb[${c}] invalid`);
      }
    }
    parts.push(`constant=${args.constantIndirectRgb.map((v) => (v as number).toFixed(8)).join(",")}`);
  }
  if (args.directExtinctionKey !== undefined) {
    if (!args.directExtinctionKey) fail(`cache key directExtinctionKey empty — refusing`);
    parts.push(`direct=${args.directExtinctionKey}`);
  }
  return parts.join("|");
}

/**
 * Shared GLSL transport evaluator for both advanced consumers. Declare the
 * uniforms before including: sampler3D uIndirectTex; vec3 uIndirectMin;
 * vec3 uIndirectSize; float uTransportMode; float uIndirectOn;
 * (uTransportMode: 0 forward exp(-K*OD) control, 1 geometric direct,
 * 2 secondary only, 3 geometric direct + secondary).
 */
export const MULTIPLE_SCATTERING_GLSL = /* glsl */ `
vec3 transportDirectVis(float od, vec3 extinctionK) {
  if (uTransportMode < 0.5) return exp(-extinctionK * od);
  if (uTransportMode > 1.5 && uTransportMode < 2.5) return vec3(0.0);
  return vec3(exp(-od));
}
// Self-shadow-aware wrapper (both consumers declare uSelfShadowOn):
// secondary-only suppresses the direct term regardless of the ablation;
// otherwise the ablation restores unit visibility exactly as before A31.
vec3 transportVisibility(float od, vec3 extinctionK) {
  if (uTransportMode > 1.5 && uTransportMode < 2.5) return vec3(0.0);
  if (uSelfShadowOn < 0.5) return vec3(1.0);
  return transportDirectVis(od, extinctionK);
}
float transportHasSecondary() {
  return (uTransportMode > 1.5) ? 1.0 : 0.0;
}
vec3 sampleIndirectRadiance(vec3 pos) {
  if (uIndirectOn < 0.5) return vec3(0.0);
  vec3 uvw = (pos - uIndirectMin) / uIndirectSize;
  if (any(lessThan(uvw, vec3(0.0))) || any(greaterThan(uvw, vec3(1.0)))) return vec3(0.0);
  return texture(uIndirectTex, uvw).rgb;
}
vec3 secondaryOutgoing(vec3 indirectRadiance, vec3 sumAp) {
  return indirectRadiance * sumAp;
}
`;
