/**
 * A34 S1: shared orthonormal physical transport frame.
 *
 * A33 kept two density fields on different grids: the harness deposited on a
 * world-axis-aligned 5 mm grid, runtime on a groom-local 5 mm grid whose
 * world cells were rotated, anisotropically scaled parallelepipeds
 * (nurse singular values .934/.894/.894, robert .820). Integrals matched
 * (det compensation) but trilinear resampling of the sharp density did not:
 * consumer-to-consumer OD median error .75-.91 (nurse).
 *
 * This module derives ONE orthonormal, head-following, metre-based frame
 * from the actual groom transform M (local -> world, 4x4):
 *
 *   M3 = R * L2F        (polar decomposition)
 *
 * where R is the proper (det +1) rotation closest to M3 and
 * L2F = R^T * M3 is the symmetric stretch in the local basis when det M > 0.
 * Frame coordinates are defined from world points as
 *
 *   p_frame = R^T * (p_world - originWorld),   originWorld = translation(M)
 *
 * and from groom-local points as p_frame = L2F * p_local. The two agree for
 * corresponding points (p_world = M3 p_local + originWorld), and distances
 * are preserved exactly: |p_frame(a) - p_frame(b)| = |M3 (a-b)| = world
 * distance. Grid axes are the columns of R in world space; both consumers
 * deposit physical curve positions (diameter applied exactly once) into the
 * same 5 mm / 10 mm frame grids with the shared conservative builder
 * (hair-optical-depth.ts), so corresponding fields coincide up to
 * floating-point representation. A rigid world transform of the whole groom
 * leaves L2F (and therefore the frame-relative density) unchanged; a scale
 * or deformation changes L2F and the physical density accordingly.
 *
 * The frame is NEVER fed canonical data into runtime: the harness builds
 * its field by transforming canonical world curves with R^T, runtime builds
 * its own field from live drawn local curves with L2F. Groom-local
 * coordinates remain the domain of attachment/projection/skull/body work;
 * only the transport (fine density, OD integration, DO secondary grid,
 * boundary binning, cluster dirs) lives in this frame.
 *
 * Degeneracy/handedness validation: non-finite or (near-)singular M3 is
 * refused; the returned rotation is asserted orthonormal with det +1
 * (mirrored M3 still yields a proper rotation via the smallest-singular-axis
 * flip, with L2F = R^T M3 carrying the reflection so distances hold).
 */

export type TransportFrame = {
  /** Proper rotation R, row-major 3x3. worldVec = R * frameVec for free vectors. */
  rotation: readonly number[];
  /** L2F = R^T * M3, row-major 3x3. frameVec = L2F * localVec. */
  localToFrame: readonly number[];
  /** World position of the frame origin (translation of the groom matrix). */
  originWorld: readonly [number, number, number];
  /** det(M3). */
  det: number;
  /** Singular values of M3, descending. */
  singularValues: readonly [number, number, number];
  /**
   * Quantized physical-geometry identity (L2F entries). Invariant under
   * rigid world motion of the groom; changes under scale/deformation.
   */
  signature: string;
};

function fail(message: string): never {
  throw new Error(`transport frame: ${message}`);
}

/** Row-major 3x3 multiply: out = a * b. */
export function multiplyMat3RowMajor(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(9).fill(0);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = (a[r * 3] as number) * (b[c] as number)
        + (a[r * 3 + 1] as number) * (b[3 + c] as number)
        + (a[r * 3 + 2] as number) * (b[6 + c] as number);
    }
  }
  return out;
}

export function transposeMat3RowMajor(a: readonly number[]): number[] {
  return [
    a[0] as number, a[3] as number, a[6] as number,
    a[1] as number, a[4] as number, a[7] as number,
    a[2] as number, a[5] as number, a[8] as number,
  ];
}

export function applyMat3RowMajor(m: readonly number[], v: readonly number[]): [number, number, number] {
  return [
    (m[0] as number) * (v[0] as number) + (m[1] as number) * (v[1] as number) + (m[2] as number) * (v[2] as number),
    (m[3] as number) * (v[0] as number) + (m[4] as number) * (v[1] as number) + (m[5] as number) * (v[2] as number),
    (m[6] as number) * (v[0] as number) + (m[7] as number) * (v[1] as number) + (m[8] as number) * (v[2] as number),
  ];
}

export function detMat3RowMajor(m: readonly number[]): number {
  return (m[0] as number) * ((m[4] as number) * (m[8] as number) - (m[5] as number) * (m[7] as number))
    - (m[1] as number) * ((m[3] as number) * (m[8] as number) - (m[5] as number) * (m[6] as number))
    + (m[2] as number) * ((m[3] as number) * (m[7] as number) - (m[4] as number) * (m[6] as number));
}

/**
 * Cyclic Jacobi eigen-decomposition of a symmetric 3x3 (row-major).
 * Returns eigenvalues (descending) and V (row-major) whose COLUMNS are the
 * corresponding unit eigenvectors: A = V * diag(values) * V^T.
 */
export function jacobiEigenSymmetric3(aIn: readonly number[]): { values: [number, number, number]; vectors: number[] } {
  const a = [...aIn];
  // Scale-aware convergence threshold.
  let scale = 0;
  for (let i = 0; i < 9; i++) scale = Math.max(scale, Math.abs(a[i] as number));
  if (!(scale > 0) || !Number.isFinite(scale)) fail("eigen-decomposition of a zero/non-finite symmetric matrix — refusing");
  const tol = scale * 1e-15;
  let v = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const at = (r: number, c: number): number => a[r * 3 + c] as number;
  // One Jacobi rotation: J = [[c, s], [-s, c]] in the (p, q) plane with
  // theta = 0.5*atan2(2*a_pq, a_qq - a_pp) annihilates a_pq under
  // A <- J^T A J (verified in tests via reconstruction). Explicit matrix
  // products (no in-place column/row updates) keep the convention honest.
  const rot = (p: number, q: number): void => {
    const apq = at(p, q);
    if (Math.abs(apq) <= tol) return;
    const app = at(p, p), aqq = at(q, q);
    const theta = 0.5 * Math.atan2(2 * apq, aqq - app);
    const c = Math.cos(theta), s = Math.sin(theta);
    const j = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    j[p * 3 + p] = c; j[q * 3 + q] = c;
    j[p * 3 + q] = s; j[q * 3 + p] = -s;
    const rotated = multiplyMat3RowMajor(transposeMat3RowMajor(j), multiplyMat3RowMajor(a, j));
    for (let i = 0; i < 9; i++) a[i] = rotated[i] as number;
    v = multiplyMat3RowMajor(v, j);
  };
  for (let sweep = 0; sweep < 100; sweep++) {
    rot(0, 1); rot(1, 2); rot(0, 2);
    const off = Math.max(Math.abs(at(0, 1)), Math.abs(at(1, 2)), Math.abs(at(0, 2)));
    if (off <= tol) break;
    if (sweep === 99) fail("Jacobi eigen-decomposition did not converge — refusing");
  }
  const diag: [number, number, number] = [at(0, 0), at(1, 1), at(2, 2)];
  const order = [0, 1, 2].sort((x, y) => (diag[y] as number) - (diag[x] as number));
  const values = order.map((i) => diag[i] as number) as [number, number, number];
  const vectors = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) vectors[r * 3 + c] = v[r * 3 + (order[c] as number)] as number;
  }
  return { values, vectors };
}

export function transportFrameFromMat3(
  m3RowMajor: readonly number[],
  originWorld: readonly [number, number, number],
): TransportFrame {
  if (m3RowMajor.length !== 9) fail(`matrix length ${m3RowMajor.length} != 9 — refusing`);
  for (let i = 0; i < 9; i++) {
    if (!Number.isFinite(m3RowMajor[i] as number)) fail(`matrix[${i}] is not finite — refusing`);
  }
  for (let i = 0; i < 3; i++) {
    if (!Number.isFinite(originWorld[i] as number)) fail(`origin[${i}] is not finite — refusing`);
  }
  const det = detMat3RowMajor(m3RowMajor);
  if (!Number.isFinite(det) || det === 0) fail(`matrix determinant ${String(det)} is degenerate — refusing`);
  // A = M^T M (symmetric PSD); eigenvalues are squared singular values.
  const m = m3RowMajor;
  const ata = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      ata[r * 3 + c] = (m[c] as number) * (m[r] as number)
        + (m[3 + c] as number) * (m[3 + r] as number)
        + (m[6 + c] as number) * (m[6 + r] as number);
    }
  }
  const { values: eig, vectors: vec } = jacobiEigenSymmetric3(ata);
  const singularValues = eig.map((e) => Math.sqrt(Math.max(0, e))) as [number, number, number];
  const sMax = singularValues[0] as number;
  const sMin = singularValues[2] as number;
  if (!(sMax > 0) || !(sMin > sMax * 1e-9)) {
    fail(`matrix is (near-)singular: singular values [${singularValues.join(", ")}] — refusing`);
  }
  // Polar orthogonal factor Q = M * V * diag(1/sigma) * V^T.
  const invSigmaV = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      invSigmaV[r * 3 + c] = (vec[r * 3 + c] as number) / (singularValues[c] as number);
    }
  }
  const stretchInv = multiplyMat3RowMajor(invSigmaV, transposeMat3RowMajor(vec));
  let rotation = multiplyMat3RowMajor(m, stretchInv);
  // Proper-rotation extraction: for a mirrored M3, flip the smallest
  // singular axis (F = I - 2 v3 v3^T) so det(R) = +1; L2F = R^T M then
  // carries the reflection while still preserving every distance.
  if (detMat3RowMajor(rotation) < 0) {
    const v3: [number, number, number] = [vec[2] as number, vec[5] as number, vec[8] as number];
    const flip = new Array<number>(9);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        flip[r * 3 + c] = (r === c ? 1 : 0) - 2 * (v3[r] as number) * (v3[c] as number);
      }
    }
    rotation = multiplyMat3RowMajor(rotation, flip);
  }
  // Validate: orthonormal, proper handedness, finite.
  const rtR = multiplyMat3RowMajor(transposeMat3RowMajor(rotation), rotation);
  let orthoErr = 0;
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      orthoErr = Math.max(orthoErr, Math.abs((rtR[r * 3 + c] as number) - (r === c ? 1 : 0)));
    }
  }
  const detR = detMat3RowMajor(rotation);
  if (!Number.isFinite(orthoErr) || orthoErr > 1e-6) fail(`extracted rotation is not orthonormal (err ${orthoErr}) — refusing`);
  if (!(detR > 0) || Math.abs(detR - 1) > 1e-6) fail(`extracted rotation has det ${detR} (handedness) — refusing`);
  const localToFrame = multiplyMat3RowMajor(transposeMat3RowMajor(rotation), m);
  for (let i = 0; i < 9; i++) {
    if (!Number.isFinite(localToFrame[i] as number) || !Number.isFinite(rotation[i] as number)) {
      fail("extracted frame is not finite — refusing");
    }
  }
  const signature = `a34frame-v1:sv=${singularValues.map((s) => s.toFixed(6)).join(",")}:l2f=${localToFrame.map((v) => v.toFixed(6)).join(",")}`;
  return {
    rotation,
    localToFrame,
    originWorld: [originWorld[0] as number, originWorld[1] as number, originWorld[2] as number],
    det,
    singularValues,
    signature,
  };
}

/** Frame from a column-major 4x4 matrix (three.js Matrix4.elements layout). */
export function transportFrameFromMatrix4(elements: ArrayLike<number>): TransportFrame {
  if (elements.length !== 16) fail(`matrix4 elements length ${elements.length} != 16 — refusing`);
  for (let i = 0; i < 16; i++) {
    if (!Number.isFinite(elements[i] as number)) fail(`matrix4[${i}] is not finite — refusing`);
  }
  const e = elements;
  const m3 = [
    e[0] as number, e[4] as number, e[8] as number,
    e[1] as number, e[5] as number, e[9] as number,
    e[2] as number, e[6] as number, e[10] as number,
  ];
  return transportFrameFromMat3(m3, [e[12] as number, e[13] as number, e[14] as number]);
}

/** Identity frame (world = frame): the no-groom-transform fallback. */
export function identityTransportFrame(): TransportFrame {
  const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  return {
    rotation: [...identity],
    localToFrame: [...identity],
    originWorld: [0, 0, 0],
    det: 1,
    singularValues: [1, 1, 1],
    signature: "a34frame-v1:identity",
  };
}

/** Groom-local point -> frame point (physical metres, distances preserved). */
export function transformLocalPointToFrame(
  frame: TransportFrame, p: readonly [number, number, number],
): [number, number, number] {
  return applyMat3RowMajor(frame.localToFrame, p);
}

/** World point -> frame point: R^T * (p - originWorld). */
export function transformWorldPointToFrame(
  frame: TransportFrame, p: readonly [number, number, number],
): [number, number, number] {
  const rel: [number, number, number] = [
    (p[0] as number) - (frame.originWorld[0] as number),
    (p[1] as number) - (frame.originWorld[1] as number),
    (p[2] as number) - (frame.originWorld[2] as number),
  ];
  return applyMat3RowMajor(transposeMat3RowMajor(frame.rotation), rel);
}

/** World free vector (direction) -> frame direction: R^T * d (unit stays unit). */
export function transformWorldDirToFrame(
  frame: TransportFrame, d: readonly [number, number, number],
): [number, number, number] {
  return applyMat3RowMajor(transposeMat3RowMajor(frame.rotation), d);
}

/** Groom-local free vector -> frame vector: L2F * d (length = world length). */
export function transformLocalDirToFrame(
  frame: TransportFrame, d: readonly [number, number, number],
): [number, number, number] {
  return applyMat3RowMajor(frame.localToFrame, d);
}
