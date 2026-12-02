// apply-neckline-triangle-id-overlay.mjs — fail-closed NECKLINE-TRI-ID-V1 lab overlay.
// Scope: four-actor-realism/source-profile/realism-neckline only. Patches
// PRIVATE copies only (per-job TMPDIR or staged MAC-lane copies). Sealed
// trees and stock live files are read-only inputs; never patched in place.
// No full sealed sources are stored in tracked artifacts: this file holds
// exact anchors + replacements only.
//
// Purpose: one-shot per-triangle identity render of the hidden-upper subset
// (mesh 4 prim 1 + prim 4). Each hidden-upper triangle is expanded to a
// diagnostic non-indexed clone with a per-vertex-constant flat color
// (constant across the triangle's 3 verts, so no interpolation): code =
// base + localTriId + 1, rgb = 24-bit big-endian bytes of code. Prim 1
// (1781 tris) takes codes 1..1781, prim 4 (33 tris) takes 1782..1814; code 0
// (background black) is never valid. Skin/shirt and all other hidden prims
// keep their actual materials, so labeled skin/shirt preserve actual depth:
// opaque ID fragments depth-test against the true shirt/skin surfaces, and
// occluded under-shirt hidden geometry stays occluded. No repositioning, no
// authored body/rig/shirt remap; skinning (JOINTS_0/WEIGHTS_0), morph targets
// (47 per prim), UVs and material lines are pinned by stride-aware exact copy.
//
// Stride hazard (fixed): ward GLTF vertex pools are interleaved (byteStride
// 52), so raw attr.array[vi*itemSize+c] reads the wrong lanes and corrupts
// skinIndex -> skeleton.bones[garbage] crash in SkinnedMesh.computeBounding
// Sphere (CDP: Cannot read properties of undefined (reading 'matrixWorld')).
// Expansion MUST read via getComponent (stride-aware) into plain attributes,
// validate joint range against the bound skeleton, and drop stale bounds
// (recompute) + groups. Single-material hidden prims only; material arrays
// fail closed (would need per-group split).
//
// Color management: vertex colors are pre-linearized from sRGB bytes with the
// exact sRGB transfer, so the renderer's linear->sRGB output stage
// round-trips to the identical byte (MeshBasicMaterial, toneMapped:false).
// A JS-side checksum over all 1814 codes refuses the patch on any mismatch.
//
// Modes:
//   node apply-neckline-triangle-id-overlay.mjs --tri-id --in FILE --out FILE
//   node apply-neckline-triangle-id-overlay.mjs --tri-id --in FILE --check
import fs from 'node:fs';

// ---- ward-page anchors (PRIVATE staged ward.mjs.4 copy, post four-actor
// overlay; each must occur exactly once) ----
const WARD_CALL_OLD = `  scene.applyDetailProfile('high');
  scene.setWorkload('dense-motion');`;
const WARD_RECEIPT_OLD = `    diagnostic: RASTERS[RASTER_NAME].diagnostic,`;

// Fail-closed preservation anchors: the 4x bind + guard, live 2048/s2
// shadows, high detail, four-actor staging, brow/lash + darkDirectional path,
// pinned actor route + sha (this overlay must NOT change the actor).
const WARD_PRESERVE = Object.freeze([
  'scene.applySourceAA(4);',
  'sourceAA.actualSamples !== 4',
  'scene.configureShadows(2048, 2, false);',
  "scene.applyDetailProfile('high');",
  'fourActor',
  'cloneActor',
  'browLashLod',
  'installDarkDirectional',
  "const ACTOR_ROUTE = '/aisha-coverage-cards.glb';",
  "const ACTOR_SHA256 = '772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0';",
]);

// Strings this overlay must never introduce (ID diagnostics only: unlit
// per-triangle solids on the hidden-upper subset; no physical upgrade, no
// IBL/env, no new lights, no transport). NOTE: `new THREE.MeshBasicMaterial`
// is the diagnostic mechanism itself (unlit, lighting-invariant by design)
// and is therefore NOT forbidden.
const WARD_FORBIDDEN = Object.freeze([
  'new THREE.MeshPhysicalMaterial',
  'MeshPhysicalMaterial(',
  'new THREE.MeshStandardMaterial',
  'clearcoat =',
  'clearcoat:',
  'RoomEnvironment(',
  'PMREMGenerator',
  '.envMap',
  'envMap:',
  'new THREE.DirectionalLight',
  'new THREE.HemisphereLight',
  'new THREE.AmbientLight',
  'XMLHttpRequest',
]);

const WARD_CALL_NEW_TRIID = `  scene.applyDetailProfile('high');
  /* NECKLINE-TRI-ID-V1 (private lab overlay; per-triangle flat ID solids for the hidden-upper subset, after high detail, before the 4x bind) */
  const necklineTriId = (() => {
    const HIDDEN_NAMES = Object.freeze({
      'openclinxr_hidden_upper_mpfb_peds_anxious_parent_body_mesh': { tris: 1781, base: 0 },
      'openclinxr_hidden_upper_mpfb_peds_anxious_parent_body_mesh.001': { tris: 33, base: 1781 },
    });
    const TOTAL_CODES = 1814;
    const srgbToLinear = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
    // JS-side checksum over the full palette (same derive as triangle_id_map.py).
    let checksumWorst = 0;
    for (let code = 1; code <= TOTAL_CODES; code++) {
      const r = (code >> 16) & 255, g = (code >> 8) & 255, b = code & 255;
      if (((r << 16) | (g << 8) | b) !== code) fail('neckline-tri-id: palette encode drift at ' + code + ' [neckline-tri-id-v1]');
      for (const v of [r, g, b]) {
        const lin = srgbToLinear(v / 255);
        const s = lin <= 0.0031308 ? 12.92 * lin : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
        const q = Math.round(s * 255);
        if (Math.abs(q - v) > checksumWorst) checksumWorst = Math.abs(q - v);
        if (q !== v) fail('neckline-tri-id: sRGB roundtrip mismatch at code ' + code + ' [neckline-tri-id-v1]');
      }
    }
    if (checksumWorst !== 0) fail('neckline-tri-id: checksum worst ' + checksumWorst + ' [neckline-tri-id-v1]');
    const seenMats = new Map();
    scene.threeScene.traverse((o) => {
      const ms = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of ms) { if (m && m.name && !(seenMats.has(m.name))) seenMats.set(m.name, m); }
    });
    for (const name of Object.keys(HIDDEN_NAMES)) {
      if (!seenMats.has(name)) fail('neckline-tri-id: hidden material missing ' + name + ' [neckline-tri-id-v1]');
    }
    if (!seenMats.has('mat_makeclothes_library_toigo_t_shirt')) fail('neckline-tri-id: shirt material not found (anatomy drift?) [neckline-tri-id-v1]');
    if (!seenMats.has('mpfb_skin_peds_anxious_parent')) fail('neckline-tri-id: skin material not found (anatomy drift?) [neckline-tri-id-v1]');
    // Interleaved-safe expansion: GLTF vertex pools are strided (byteStride
    // 52), so raw attr.array[vi*itemSize+c] reads the wrong lanes and corrupts
    // skinIndex -> skeleton.bones[garbage] crash in computeBoundingSphere.
    // Always read via getComponent (stride-aware) into plain attributes.
    const expandAttr = (attr, triCount, idx) => {
      const out = new (attr.array.constructor)(triCount * 3 * attr.itemSize);
      for (let t = 0; t < triCount; t++) {
        for (let k = 0; k < 3; k++) {
          const vi = idx[t * 3 + k];
          for (let c = 0; c < attr.itemSize; c++) out[(t * 3 + k) * attr.itemSize + c] = attr.getComponent(vi, c);
        }
      }
      return new THREE.BufferAttribute(out, attr.itemSize, !!attr.normalized);
    };
    const idMaterial = new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, side: THREE.DoubleSide, toneMapped: false });
    let replaced = 0;
    const perName = {};
    scene.threeScene.traverse((o) => {
      const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of mats) {
        if (m && m.name && (m.name in HIDDEN_NAMES) && Array.isArray(o.material)) fail('neckline-tri-id: hidden material in material array (group split drift?) [neckline-tri-id-v1]');
      }
      const m = Array.isArray(o.material) ? null : o.material;
      if (!m || !m.name || !(m.name in HIDDEN_NAMES)) return;
      if (!o.isSkinnedMesh) fail('neckline-tri-id: hidden mesh not SkinnedMesh (rig drift?) [neckline-tri-id-v1]');
      if (!o.geometry || !o.geometry.index) fail('neckline-tri-id: hidden mesh not indexed (geometry drift?) [neckline-tri-id-v1]');
      if (!o.skeleton || !o.skeleton.bones) fail('neckline-tri-id: hidden mesh has no skeleton bind (bind drift?) [neckline-tri-id-v1]');
      const slot = HIDDEN_NAMES[m.name];
      const idx = o.geometry.index.array;
      const triCount = (idx.length / 3) | 0;
      if (triCount !== slot.tris) fail('neckline-tri-id: tri count ' + triCount + ' for ' + m.name + ' (want ' + slot.tris + ') [neckline-tri-id-v1]');
      const src = o.geometry;
      if (!src.attributes.skinIndex || !src.attributes.skinWeight) fail('neckline-tri-id: hidden mesh missing skin attributes (skinning drift?) [neckline-tri-id-v1]');
      {
        const si = src.attributes.skinIndex;
        let jmax = -1;
        for (let i = 0; i < si.count; i++) {
          for (let c = 0; c < si.itemSize; c++) {
            const v = si.getComponent(i, c);
            if (v > jmax) jmax = v;
          }
        }
        if (!(jmax < o.skeleton.bones.length)) fail('neckline-tri-id: joint index ' + jmax + ' out of range (' + o.skeleton.bones.length + ' bones) [neckline-tri-id-v1]');
      }
      if (o.morphTargetInfluences && o.morphTargetInfluences.length !== 47) fail('neckline-tri-id: morph influence count ' + o.morphTargetInfluences.length + ' (want 47) [neckline-tri-id-v1]');
      const dst = new THREE.BufferGeometry();
      for (const name of Object.keys(src.attributes)) {
        dst.setAttribute(name, expandAttr(src.attributes[name], triCount, idx));
      }
      if (!dst.attributes.skinIndex || !dst.attributes.skinWeight) fail('neckline-tri-id: skin attributes lost in expand (expand drift?) [neckline-tri-id-v1]');
      dst.morphTargetsRelative = !!src.morphTargetsRelative;
      for (const kind of ['position', 'normal']) {
        const list = src.morphAttributes && src.morphAttributes[kind];
        if (!list || list.length !== 47) fail('neckline-tri-id: morph count ' + (list ? list.length : 0) + ' kind ' + kind + ' (want 47) [neckline-tri-id-v1]');
        dst.morphAttributes[kind] = list.map((ma) => expandAttr(ma, triCount, idx));
      }
      for (const kind of Object.keys(src.morphAttributes || {})) {
        if (kind !== 'position' && kind !== 'normal') fail('neckline-tri-id: unexpected morph kind ' + kind + ' (morph drift?) [neckline-tri-id-v1]');
      }
      const col = new Float32Array(triCount * 3 * 3);
      for (let t = 0; t < triCount; t++) {
        const code = slot.base + t + 1;
        const fr = srgbToLinear(((code >> 16) & 255) / 255), fg = srgbToLinear(((code >> 8) & 255) / 255), fb = srgbToLinear((code & 255) / 255);
        for (let k = 0; k < 3; k++) { col[(t * 3 + k) * 3] = fr; col[(t * 3 + k) * 3 + 1] = fg; col[(t * 3 + k) * 3 + 2] = fb; }
      }
      dst.setAttribute('color', new THREE.BufferAttribute(col, 3));
      dst.clearGroups();
      dst.boundingSphere = null;
      dst.boundingBox = null;
      // Skeleton bind lives on the mesh (skeleton/bindMatrix), untouched by
      // this geometry-only swap; null bounds force a skinning-aware recompute.
      o.geometry = dst;
      o.material = idMaterial;
      replaced++;
      perName[m.name] = (perName[m.name] || 0) + 1;
    });
    const names = Object.keys(HIDDEN_NAMES);
    for (const name of names) {
      if (!(perName[name] >= 1)) fail('neckline-tri-id: no mesh replaced for ' + name + ' [neckline-tri-id-v1]');
      if (perName[name] !== perName[names[0]]) fail('neckline-tri-id: rig pairing drift ' + JSON.stringify(perName) + ' [neckline-tri-id-v1]');
    }
    return Object.freeze({ treatment: 'neckline-tri-id-v1', mode: 'tri-id', replacedMeshes: replaced, perMaterial: Object.freeze({ ...perName }), totalCodes: TOTAL_CODES, checksumWorstLSB: checksumWorst });
  })(); /* NECKLINE-TRI-ID-V1 */
  scene.setWorkload('dense-motion');`;

const WARD_RECEIPT_NEW = `    diagnostic: RASTERS[RASTER_NAME].diagnostic,
    necklineTriId: Object.freeze({ arm: 'neckline-tri-id-v1', mode: 'tri-id', source: necklineTriId }), /* NECKLINE-TRI-ID-V1 witness (top-level; stock driver ignores unknown fields) */`;

function countOccurrences(haystack, needle) {
  let n = 0;
  let i = 0;
  for (;;) {
    const j = haystack.indexOf(needle, i);
    if (j === -1) return n;
    n++;
    i = j + needle.length;
  }
}

function applyTriId(text) {
  for (const [id, old] of [['tri-id-call', WARD_CALL_OLD], ['tri-id-receipt', WARD_RECEIPT_OLD]]) {
    if (countOccurrences(text, old) !== 1) throw new Error(`tri-id anchor drift ${id} (want exactly 1)`);
  }
  for (const keep of WARD_PRESERVE) {
    if (!text.includes(keep)) throw new Error(`tri-id: preservation anchor lost: ${keep}`);
  }
  for (const bad of WARD_FORBIDDEN) {
    if (text.includes(bad)) throw new Error(`tri-id: forbidden construct already present: ${bad}`);
  }
  if (text.includes('NECKLINE-TRI-ID-V1') || text.includes('neckline-tri-id-v1')) {
    throw new Error('tri-id: already patched (refusing double-apply)');
  }
  if (!text.includes('fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },') && !text.includes('skeletonWitness:')) {
    throw new Error('tri-id: not a staged four-actor copy (refusing sealed 1-actor input)');
  }
  const fetchBefore = countOccurrences(text, 'fetch(');
  text = text.replace(WARD_CALL_OLD, WARD_CALL_NEW_TRIID)
    .replace(WARD_RECEIPT_OLD, WARD_RECEIPT_NEW);
  for (const keep of WARD_PRESERVE) {
    if (!text.includes(keep)) throw new Error(`tri-id: preservation anchor lost after transform: ${keep}`);
  }
  for (const bad of WARD_FORBIDDEN) {
    if (text.includes(bad)) throw new Error(`tri-id: forbidden construct introduced: ${bad}`);
  }
  if (countOccurrences(text, 'fetch(') !== fetchBefore) {
    throw new Error('tri-id: fetch count changed (no transport may be added)');
  }
  if (countOccurrences(text, 'NECKLINE-TRI-ID-V1') !== 3) {
    throw new Error('tri-id: marker count drift (want 3 NECKLINE-TRI-ID-V1 sites)');
  }
  if (countOccurrences(text, 'neckline-tri-id-v1') !== 21) {
    throw new Error(`tri-id: fail-id count drift (want 21 neckline-tri-id-v1 sites, got ${countOccurrences(text, 'neckline-tri-id-v1')})`);
  }
  return text;
}

const args = process.argv.slice(2);
const get = (k) => {
  const i = args.indexOf(k);
  return i === -1 ? null : (args[i + 1] ?? null);
};

try {
  if (!args.includes('--tri-id')) throw new Error('usage: --tri-id --in FILE (--out FILE | --check)');
  const fin = get('--in');
  if (!fin) throw new Error('usage: --tri-id --in FILE (--out FILE | --check)');
  const src = fs.readFileSync(fin, 'utf8');
  if (args.includes('--check')) {
    const counts = {
      call: countOccurrences(src, WARD_CALL_OLD),
      receipt: countOccurrences(src, WARD_RECEIPT_OLD),
    };
    console.log(JSON.stringify({ scope: 'neckline-tri-id-check', in: fin, counts }));
    process.exit(counts.call === 1 && counts.receipt === 1 ? 0 : 1);
  }
  const fout = get('--out');
  if (!fout) throw new Error('usage: --tri-id --in FILE --out FILE');
  fs.writeFileSync(fout, applyTriId(src));
  console.log(JSON.stringify({ scope: 'neckline-tri-id-apply', in: fin, out: fout, treatment: 'neckline-tri-id-v1' }));
} catch (e) {
  console.error(`apply-neckline-triangle-id-overlay: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
