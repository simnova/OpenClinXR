// cloth-cover.mjs: which skin and garment rows of a cast actor sit close enough, in the poses the runtime plays, that
// simplifying them can push skin through the cloth.
//
// Layers come from glTF names and materials. The body is the mesh whose name ends in "_body"; its primitives with an
// invisible material (MASK below the cutoff, no texture) are already hidden and are ignored. A cover is an opaque
// non-body mesh other than eyes, teeth, tongue, brows, lashes, hair, footwear and declared placeholders.
//
// Poses (castPoses): the rest pose plus room/cast-poses.fixture.json, the bone rotations `pnpm lod:cover-poses` reads
// from the runtime (clips with the idle posture pass, seated, supine). A stem missing from the fixture falls back to
// its own clips sampled at three times. Every tier of a catalog shares the skeleton, so one pose list poses all tiers.
//
// clothContactVertices: the rows the builder locks (build.mjs clothContact).
// countBodyThroughCloth / catalogBodyThroughCloth: the measure the station test compares across tiers.
import { existsSync, readFileSync } from "node:fs";
import { readRows } from "@station-humanoid-lod-lib/room";
import { glbFromBytes } from "@station-humanoid-lod-lib/glb";

const POSE_FIXTURE = new URL("./cast-poses.fixture.json", import.meta.url);

/** Skin is under a garment when a ray this long along its normal meets one at rest. */
const COVER_RAY_M = 0.1;
export const POKE_PROBE_M = 0.03;
const NOT_COVER = /eye|teeth|tongue|brow|lash|hair|declared|footwear|shoe|boot/i;

function invisible(material) {
  if (!material) return false;
  const alpha = material.pbrMetallicRoughness?.baseColorFactor?.[3] ?? 1;
  const textured = material.pbrMetallicRoughness?.baseColorTexture !== undefined;
  if (textured) return false;
  if (material.alphaMode === "MASK") return alpha < (material.alphaCutoff ?? 0.5);
  if (material.alphaMode === "BLEND") return alpha === 0;
  return false;
}

/** Role of every primitive: "skin" (visible body), "hidden" (invisible body), "cover", or null. */
function primitiveRoles(doc) {
  return doc.meshes.map(mesh => mesh.primitives.map(primitive => {
    const material = doc.materials?.[primitive.material];
    if ((primitive.mode ?? 4) !== 4) return null;
    if (/_body$/.test(mesh.name)) return invisible(material) ? "hidden" : "skin";
    const opaque = material && (material.alphaMode ?? "OPAQUE") === "OPAQUE";
    return opaque && !NOT_COVER.test(mesh.name) ? "cover" : null;
  }));
}

// ---- matrices (column-major 4x4) ----
function compose(t = [0, 0, 0], r = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = r;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2, yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return Float64Array.of(
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1);
}

function multiply(a, b) {
  const out = new Float64Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return out;
}

// ---- animation sampling ----
function sampleChannel(source, sampler, path, time) {
  const input = readRows(source, source.doc.accessors[sampler.input]);
  const output = readRows(source, source.doc.accessors[sampler.output]);
  const width = path === "rotation" ? 4 : 3;
  const cubic = sampler.interpolation === "CUBICSPLINE";
  const value = key => {
    const start = (cubic ? key * 3 + 1 : key) * width;
    return Array.from(output.subarray(start, start + width));
  };
  if (time <= input[0] || input.length === 1) return value(0);
  if (time >= input[input.length - 1]) return value(input.length - 1);
  let key = 0;
  while (input[key + 1] < time) key++;
  if (sampler.interpolation === "STEP") return value(key);
  const f = (time - input[key]) / (input[key + 1] - input[key]);
  const a = value(key), b = value(key + 1);
  if (path !== "rotation") return a.map((v, i) => v + (b[i] - v) * f);
  const dot = a.reduce((sum, v, i) => sum + v * b[i], 0);
  const sign = dot < 0 ? -1 : 1;
  const q = a.map((v, i) => v + (sign * b[i] - v) * f);
  const length = Math.hypot(...q);
  return q.map(v => v / length);
}

/** Rest pose plus every clip sampled at evenly spaced times. A pose maps node id to a TRS override. */
function clipPoses(source, samplesPerClip = 3) {
  const poses = [{ name: "rest", overrides: new Map() }];
  for (const animation of source.doc.animations ?? []) {
    let end = 0;
    for (const sampler of animation.samplers) {
      const input = source.doc.accessors[sampler.input];
      end = Math.max(end, input.max?.[0] ?? readRows(source, input).at(-1));
    }
    for (let k = 0; k < samplesPerClip; k++) {
      const time = samplesPerClip === 1 ? 0 : end * k / (samplesPerClip - 1);
      const overrides = new Map();
      for (const channel of animation.channels) {
        const { node, path } = channel.target;
        if (node === undefined || !["translation", "rotation", "scale"].includes(path)) continue;
        const entry = overrides.get(node) ?? {};
        entry[path] = sampleChannel(source, animation.samplers[channel.sampler], path, time);
        overrides.set(node, entry);
      }
      poses.push({ name: `${animation.name ?? "clip"}@${time.toFixed(2)}`, overrides });
    }
  }
  return poses;
}

// three.js PropertyBinding.sanitizeNodeName: the fixture is keyed by the bone names the runtime sees.
const sanitize = name => name.replace(/\s/g, "_").replace(/[[\]./:]/g, "");

/**
 * The runtime poses for one cast stem (pnpm lod:cover-poses), plus the rest pose. Falls back to clipPoses when the
 * fixture has no entry for the stem.
 */
export function castPoses(source, stem, fixture = existsSync(POSE_FIXTURE) ? JSON.parse(readFileSync(POSE_FIXTURE, "utf8")) : null) {
  const entry = fixture?.stems?.[stem];
  if (!entry) return clipPoses(source);
  const ids = new Map();
  source.doc.nodes.forEach((node, id) => {
    const name = sanitize(node.name ?? "");
    ids.set(name, ids.has(name) ? -1 : id);
  });
  const poses = [{ name: "rest", overrides: new Map() }];
  for (const [name, rotations] of Object.entries(entry)) {
    const overrides = new Map();
    for (const [bone, rotation] of Object.entries(rotations)) {
      const id = ids.get(bone);
      if (id !== undefined && id >= 0) overrides.set(id, { rotation });
    }
    poses.push({ name, overrides });
  }
  return poses;
}

function worldMatrices(doc, overrides) {
  const world = new Array(doc.nodes.length);
  const visit = (id, parent) => {
    const node = doc.nodes[id];
    const o = overrides.get(id) ?? {};
    const local = node.matrix && !overrides.has(id) ? Float64Array.from(node.matrix)
      : compose(o.translation ?? node.translation, o.rotation ?? node.rotation, o.scale ?? node.scale);
    world[id] = parent ? multiply(parent, local) : local;
    for (const child of node.children ?? []) visit(child, world[id]);
  };
  const roots = doc.scenes?.[doc.scene ?? 0]?.nodes
    ?? doc.nodes.map((_, id) => id).filter(id => !doc.nodes.some(n => n.children?.includes(id)));
  for (const id of roots) visit(id, null);
  for (let id = 0; id < world.length; id++) world[id] ??= compose();
  return world;
}

// ---- posed geometry ----
function primitiveData(source, meshId, primitiveId, withNormals) {
  const doc = source.doc;
  const mesh = doc.meshes[meshId];
  const p = mesh.primitives[primitiveId];
  const positionAccessor = doc.accessors[p.attributes.POSITION];
  const position = readRows(source, positionAccessor);
  const weights = mesh.weights ?? [];
  (p.targets ?? []).forEach((target, t) => {
    if (!weights[t] || target.POSITION === undefined) return;
    const delta = readRows(source, doc.accessors[target.POSITION]);
    for (let i = 0; i < position.length; i++) position[i] += weights[t] * delta[i];
  });
  const indices = p.indices === undefined ? Uint32Array.from({ length: positionAccessor.count }, (_, i) => i)
    : readRows(source, doc.accessors[p.indices], Uint32Array);
  const normal = withNormals && p.attributes.NORMAL !== undefined ? readRows(source, doc.accessors[p.attributes.NORMAL]) : null;
  const joints = p.attributes.JOINTS_0 !== undefined ? readRows(source, doc.accessors[p.attributes.JOINTS_0], Uint32Array) : null;
  const skinWeights = p.attributes.WEIGHTS_0 !== undefined ? readRows(source, doc.accessors[p.attributes.WEIGHTS_0]) : null;
  const node = doc.nodes.findIndex(n => n.mesh === meshId);
  return { meshId, primitiveId, position, normal, indices, joints, skinWeights, node, skin: doc.nodes[node]?.skin };
}

function pose(source, data, world, ibmCache) {
  const count = data.position.length / 3;
  const out = new Float32Array(count * 3);
  const normals = data.normal ? new Float32Array(count * 3) : null;
  let joint = null;
  if (data.skin !== undefined && data.joints && data.skinWeights) {
    const skin = source.doc.skins[data.skin];
    if (!ibmCache.has(data.skin)) {
      ibmCache.set(data.skin, skin.inverseBindMatrices === undefined ? null
        : readRows(source, { ...source.doc.accessors[skin.inverseBindMatrices], type: "SCALAR",
          count: source.doc.accessors[skin.inverseBindMatrices].count * 16 }));
    }
    const ibm = ibmCache.get(data.skin);
    joint = skin.joints.map((node, j) => ibm ? multiply(world[node], ibm.subarray(j * 16, j * 16 + 16)) : world[node]);
  }
  const m = new Float64Array(16);
  for (let v = 0; v < count; v++) {
    if (joint) {
      m.fill(0);
      for (let k = 0; k < 4; k++) {
        const w = data.skinWeights[v * 4 + k];
        if (!w) continue;
        const jm = joint[data.joints[v * 4 + k]];
        for (let i = 0; i < 16; i++) m[i] += w * jm[i];
      }
    } else m.set(world[data.node] ?? compose());
    const x = data.position[v * 3], y = data.position[v * 3 + 1], z = data.position[v * 3 + 2];
    out[v * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[v * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[v * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
    if (normals) {
      const a = data.normal[v * 3], b = data.normal[v * 3 + 1], c = data.normal[v * 3 + 2];
      const nx = m[0] * a + m[4] * b + m[8] * c, ny = m[1] * a + m[5] * b + m[9] * c, nz = m[2] * a + m[6] * b + m[10] * c;
      const length = Math.hypot(nx, ny, nz) || 1;
      normals[v * 3] = nx / length; normals[v * 3 + 1] = ny / length; normals[v * 3 + 2] = nz / length;
    }
  }
  return { position: out, normal: normals };
}

// ---- spatial grid of triangles ----
const CELL = 0.03;
const cellOf = v => Math.floor(v / CELL);
const cellKey = (x, y, z) => ((x + 2048) * 4096 + (y + 2048)) * 4096 + (z + 2048);

function triangleGrid(triangles) {
  const grid = new Map();
  const count = triangles.length / 9;
  for (let t = 0; t < count; t++) {
    const o = t * 9;
    const lo = [0, 1, 2].map(a => cellOf(Math.min(triangles[o + a], triangles[o + 3 + a], triangles[o + 6 + a])));
    const hi = [0, 1, 2].map(a => cellOf(Math.max(triangles[o + a], triangles[o + 3 + a], triangles[o + 6 + a])));
    for (let x = lo[0]; x <= hi[0]; x++) for (let y = lo[1]; y <= hi[1]; y++) for (let z = lo[2]; z <= hi[2]; z++) {
      const key = cellKey(x, y, z);
      const bucket = grid.get(key);
      if (bucket) bucket.push(t); else grid.set(key, [t]);
    }
  }
  const stamp = new Uint32Array(count);
  let epoch = 0;
  return {
    query(lo, hi, visit) {
      epoch++;
      for (let x = cellOf(lo[0]); x <= cellOf(hi[0]); x++) for (let y = cellOf(lo[1]); y <= cellOf(hi[1]); y++)
        for (let z = cellOf(lo[2]); z <= cellOf(hi[2]); z++) {
          const bucket = grid.get(cellKey(x, y, z));
          if (!bucket) continue;
          for (const t of bucket) {
            if (stamp[t] === epoch) continue;
            stamp[t] = epoch;
            if (visit(t)) return true;
          }
        }
      return false;
    },
  };
}

/** Segment a->a+d against triangle at offset o of tris; t in [0, 1]. */
function segmentHits(ax, ay, az, dx, dy, dz, tris, o) {
  const v0x = tris[o], v0y = tris[o + 1], v0z = tris[o + 2];
  const e1x = tris[o + 3] - v0x, e1y = tris[o + 4] - v0y, e1z = tris[o + 5] - v0z;
  const e2x = tris[o + 6] - v0x, e2y = tris[o + 7] - v0y, e2z = tris[o + 8] - v0z;
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-14) return false;
  const inv = 1 / det;
  const sx = ax - v0x, sy = ay - v0y, sz = az - v0z;
  const u = (sx * px + sy * py + sz * pz) * inv;
  if (u < 0 || u > 1) return false;
  const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < 0 || u + v > 1) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t >= 0 && t <= 1;
}

function layers(source, withNormals) {
  const roles = primitiveRoles(source.doc);
  const skin = [], cover = [];
  roles.forEach((list, meshId) => list.forEach((role, primitiveId) => {
    if (role === "skin") skin.push(primitiveData(source, meshId, primitiveId, withNormals));
    else if (role === "cover") cover.push(primitiveData(source, meshId, primitiveId, false));
  }));
  return { skin, cover };
}

function coverTriangles(source, cover, world, ibmCache) {
  const total = cover.reduce((sum, c) => sum + c.indices.length, 0);
  const tris = new Float64Array(total * 3);
  let o = 0;
  for (const c of cover) {
    const { position } = pose(source, c, world, ibmCache);
    for (const v of c.indices) {
      tris[o++] = position[v * 3]; tris[o++] = position[v * 3 + 1]; tris[o++] = position[v * 3 + 2];
    }
  }
  return tris;
}

/**
 * Visible body triangles that pass the garment surface, per pose and summed, with their area. A triangle passes when a
 * vertex that sits under a garment at rest (restCovered) has a cover triangle within POKE_PROBE_M behind it (back
 * along its normal, into the body) in the pose. The area counts a triangle by the share of its vertices that pass.
 */
export function countBodyThroughCloth(source, poses = clipPoses(source), probeM = POKE_PROBE_M) {
  const { skin, cover } = layers(source, true);
  const ibmCache = new Map();
  const underCloth = restCovered(source, skin, cover, ibmCache);
  const perPose = [];
  for (const p of poses) {
    const world = worldMatrices(source.doc, p.overrides);
    const tris = coverTriangles(source, cover, world, ibmCache);
    const grid = triangleGrid(tris);
    let count = 0;
    let area = 0;
    skin.forEach((s, i) => {
      const { position, normal } = pose(source, s, world, ibmCache);
      if (!normal) return;
      const under = underCloth[i];
      const through = new Int8Array(position.length / 3).fill(-1);
      const passes = v => {
        if (through[v] >= 0) return through[v];
        if (!under[v]) return (through[v] = 0);
        const ax = position[v * 3], ay = position[v * 3 + 1], az = position[v * 3 + 2];
        const dx = -normal[v * 3] * probeM, dy = -normal[v * 3 + 1] * probeM, dz = -normal[v * 3 + 2] * probeM;
        const lo = [Math.min(ax, ax + dx), Math.min(ay, ay + dy), Math.min(az, az + dz)];
        const hi = [Math.max(ax, ax + dx), Math.max(ay, ay + dy), Math.max(az, az + dz)];
        through[v] = grid.query(lo, hi, t => segmentHits(ax, ay, az, dx, dy, dz, tris, t * 9)) ? 1 : 0;
        return through[v];
      };
      for (let n = 0; n < s.indices.length; n += 3) {
        const [a, b, c] = [s.indices[n], s.indices[n + 1], s.indices[n + 2]];
        if (a === b || a === c || b === c) continue;
        const passing = passes(a) + passes(b) + passes(c);
        if (!passing) continue;
        count++;
        const ux = position[b * 3] - position[a * 3], uy = position[b * 3 + 1] - position[a * 3 + 1], uz = position[b * 3 + 2] - position[a * 3 + 2];
        const vx = position[c * 3] - position[a * 3], vy = position[c * 3 + 1] - position[a * 3 + 1], vz = position[c * 3 + 2] - position[a * 3 + 2];
        area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2 * passing / 3;
      }
    });
    perPose.push({ pose: p.name, triangles: count, areaM2: area });
  }
  return { total: perPose.reduce((sum, p) => sum + p.triangles, 0),
    areaM2: perPose.reduce((sum, p) => sum + p.areaM2, 0), perPose };
}

/** Per skin primitive, the vertices whose outward ray of COVER_RAY_M meets a cover triangle at rest. */
function restCovered(source, skin, cover, ibmCache, rayM = COVER_RAY_M) {
  const world = worldMatrices(source.doc, new Map());
  const tris = coverTriangles(source, cover, world, ibmCache);
  const grid = triangleGrid(tris);
  return skin.map(s => {
    const { position, normal } = pose(source, s, world, ibmCache);
    const covered = new Uint8Array(position.length / 3);
    if (!normal) return covered;
    for (const v of s.indices) {
      if (covered[v]) continue;
      const ax = position[v * 3], ay = position[v * 3 + 1], az = position[v * 3 + 2];
      const dx = normal[v * 3] * rayM, dy = normal[v * 3 + 1] * rayM, dz = normal[v * 3 + 2] * rayM;
      const lo = [Math.min(ax, ax + dx), Math.min(ay, ay + dy), Math.min(az, az + dz)];
      const hi = [Math.max(ax, ax + dx), Math.max(ay, ay + dy), Math.max(az, az + dz)];
      if (grid.query(lo, hi, t => segmentHits(ax, ay, az, dx, dy, dz, tris, t * 9))) covered[v] = 1;
    }
    return covered;
  });
}

/** Squared distance from point (px,py,pz) to the triangle at offset o of tris (Ericson 5.1.5). */
function triangleDistance2(px, py, pz, tris, o) {
  const ax = tris[o], ay = tris[o + 1], az = tris[o + 2];
  const abx = tris[o + 3] - ax, aby = tris[o + 4] - ay, abz = tris[o + 5] - az;
  const acx = tris[o + 6] - ax, acy = tris[o + 7] - ay, acz = tris[o + 8] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  const at = (u, v) => {
    const qx = ax + abx * u + acx * v - px, qy = ay + aby * u + acy * v - py, qz = az + abz * u + acz * v - pz;
    return qx * qx + qy * qy + qz * qz;
  };
  if (d1 <= 0 && d2 <= 0) return at(0, 0);
  const bpx = px - tris[o + 3], bpy = py - tris[o + 4], bpz = pz - tris[o + 5];
  const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return at(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
  const cpx = px - tris[o + 6], cpy = py - tris[o + 7], cpz = pz - tris[o + 8];
  const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return at(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + d5 - d6);
    return at(1 - w, w);
  }
  const den = 1 / (va + vb + vc);
  return at(vb * den, vc * den);
}

/**
 * Vertices to hold out of simplification, keyed "mesh:primitive": skin vertices under a garment at rest (restCovered)
 * within holdM of a cover surface, and cover vertices within holdM of that skin, in any pose. Simplification moves a vertex by up to the tier's
 * errorLimit, so two layers farther apart than twice that cannot be pushed through each other; closer ones keep their
 * full-tier positions and triangles.
 */
export function clothContactVertices(source, poses, holdM) {
  const { skin: allSkin, cover } = layers(source, true);
  const ibmCache = new Map();
  // Only skin that sits under a garment at rest: a hand resting on a trouser leg is a contact, not a poke-through.
  const under = restCovered(source, allSkin, cover, ibmCache);
  const skin = allSkin.map((d, i) => {
    const kept = [];
    for (let n = 0; n < d.indices.length; n += 3) {
      const [a, b, c] = [d.indices[n], d.indices[n + 1], d.indices[n + 2]];
      if (under[i][a] || under[i][b] || under[i][c]) kept.push(a, b, c);
    }
    return { ...d, indices: Uint32Array.from(kept) };
  });
  const locks = new Map();
  const lockOf = data => {
    const key = `${data.meshId}:${data.primitiveId}`;
    if (!locks.has(key)) locks.set(key, new Uint8Array(data.position.length / 3));
    return locks.get(key);
  };
  const hold2 = holdM * holdM;
  const near = (position, indices, lock, grid, tris) => {
    for (const v of indices) {
      if (lock[v]) continue;
      const x = position[v * 3], y = position[v * 3 + 1], z = position[v * 3 + 2];
      if (grid.query([x - holdM, y - holdM, z - holdM], [x + holdM, y + holdM, z + holdM],
        t => triangleDistance2(x, y, z, tris, t * 9) < hold2)) lock[v] = 1;
    }
  };
  const flatten = (list, posed) => {
    const total = list.reduce((sum, d) => sum + d.indices.length, 0);
    const tris = new Float64Array(total * 3);
    let o = 0;
    list.forEach((d, i) => {
      for (const v of d.indices) {
        tris[o++] = posed[i][v * 3]; tris[o++] = posed[i][v * 3 + 1]; tris[o++] = posed[i][v * 3 + 2];
      }
    });
    return tris;
  };
  for (const p of poses) {
    const world = worldMatrices(source.doc, p.overrides);
    const skinPosed = skin.map(d => pose(source, d, world, ibmCache).position);
    const coverPosed = cover.map(d => pose(source, d, world, ibmCache).position);
    const coverTris = flatten(cover, coverPosed);
    const skinTris = flatten(skin, skinPosed);
    const coverGrid = triangleGrid(coverTris);
    const skinGrid = triangleGrid(skinTris);
    skin.forEach((d, i) => near(skinPosed[i], d.indices, lockOf(d), coverGrid, coverTris));
    cover.forEach((d, i) => near(coverPosed[i], d.indices, lockOf(d), skinGrid, skinTris));
  }
  // Hold the one-ring of every held skin vertex as well, so each skin triangle that touches a held vertex keeps its
  // full-tier shape instead of being merged into a larger one that reaches through the cloth.
  for (const d of allSkin) {
    const lock = locks.get(`${d.meshId}:${d.primitiveId}`);
    if (!lock) continue;
    const ring = [];
    for (let n = 0; n < d.indices.length; n += 3) {
      const [a, b, c] = [d.indices[n], d.indices[n + 1], d.indices[n + 2]];
      if (lock[a] || lock[b] || lock[c]) ring.push(a, b, c);
    }
    for (const v of ring) lock[v] = 1;
  }
  return locks;
}

/** countBodyThroughCloth for every tier of one catalog, posed by the stem's runtime poses read from the full tier. */
export function catalogBodyThroughCloth(stem, tierBytes) {
  const full = glbFromBytes(tierBytes.full);
  const poses = castPoses(full, stem);
  return Object.fromEntries(Object.entries(tierBytes).map(([tier, bytes]) => {
    const { total, areaM2 } = countBodyThroughCloth(tier === "full" ? full : glbFromBytes(bytes), poses);
    return [tier, { triangles: total, areaM2 }];
  }));
}
