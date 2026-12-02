// apply-ibl-overlay.mjs — fail-closed IBL-V1 lab overlay (realism-ibl/ only).
// Patches PRIVATE ward-page copies only (per-job TMPDIR or staged mac-lane
// copies). Sealed trees and stock live files are read-only inputs.
//
// Treatment (one lighting factor; ward-page only):
//   - Local RoomEnvironment PMREM (authored p18z76 portrait recipe: sigma 0.04,
//     intensity 0.3, sealed ACES exposure 1.05 kept) bound ONLY onto the three
//     render-parity slots (b3dbef3a1/ee20f4c6c/3da9acd3b):
//       eye  mat_makeclothes_library_eyes_peds_anxious_parent
//       lash aisha_sourcebake_lash_mat / brow aisha_sourcebake_brow_mat
//     via material.envMap = pmrem texture, envMapIntensity 0.3,
//     envMapRotation identity. scene.environment is NEVER assigned (no
//     walls/room global wash, no matte tokens).
//   - Stable PBR kept: plain MeshStandardMaterial, no MeshPhysicalMaterial /
//     clearcoat / sheen / transmission upgrade (darkDirectional eligibility
//     preserved); eye roughness NOT rewritten; iris map/color/emissive/alpha
//     re-asserted identical (no brighter pupil from washing white).
//   - No new lights, no shadow/MSAA/raster/camera/pose change, no transport,
//     no fetch. Served /aisha-scene.mjs stays byte-identical.
//
// Modes:
//   node apply-ibl-overlay.mjs --ward --in FILE --out FILE
//   node apply-ibl-overlay.mjs --ward --in FILE --check
import fs from 'node:fs';

const IMPORT_OLD = `import * as THREE from 'three';`;
const IMPORT_NEW = `import * as THREE from 'three';
import { RoomEnvironment } from '/three-addons/environments/RoomEnvironment.js'; /* IBL-V1 (ward-page local PMREM; no sealed module copy; server already serves /three-addons/**) */`;

const WARD_CALL_OLD = `  scene.applyDetailProfile('high');
  scene.setWorkload('dense-motion');`;
const WARD_RECEIPT_OLD = `    diagnostic: RASTERS[RASTER_NAME].diagnostic,`;

const WARD_PRESERVE = Object.freeze([
  'scene.applySourceAA(4);',
  'sourceAA.actualSamples !== 4',
  'scene.configureShadows(2048, 2, false);',
  "scene.applyDetailProfile('high');",
  'fourActor',
  'cloneActor',
  'browLashLod',
  'installDarkDirectional',
]);

// Global-wash / upgrade / transport constructs this lane must never
// introduce (checked as construction patterns). Per-material '.envMap =' on
// the three pinned slots IS the treatment and is asserted positively below;
// scene-level environment assignment stays forbidden.
const WARD_FORBIDDEN = Object.freeze([
  'new THREE.MeshPhysicalMaterial',
  'MeshPhysicalMaterial(',
  'clearcoat =',
  'clearcoat:',
  'scene.environment =',
  'scene.environmentIntensity',
  'new THREE.DirectionalLight',
  'new THREE.HemisphereLight',
  'new THREE.AmbientLight',
  'matteRoom',
  'matte:',
  'SUPERSAMPLE-SOURCE-V1',
  'REALISM-OCULAR-V1',
  'OCULAR-V1',
  'XMLHttpRequest',
]);

const WARD_CALL_NEW = `  scene.applyDetailProfile('high');
  /* IBL-V1 (private lab overlay; local RoomEnvironment PMREM bound only to eye/lash/brow, after high detail, before the 4x bind) */
  const ibl = (() => {
    const EYE_MAT = 'mat_makeclothes_library_eyes_peds_anxious_parent';
    const LASH_BROW = ['aisha_sourcebake_lash_mat', 'aisha_sourcebake_brow_mat'];
    const ENV_INTENSITY = 0.3, PMREM_SIGMA = 0.04;
    if (!scene.renderer) fail('ibl: scene.renderer hook missing (minimal hook: scene.renderer + scene.threeScene) [ibl-v1]');
    if (!scene.threeScene) fail('ibl: scene.threeScene hook missing (minimal hook: scene.renderer + scene.threeScene) [ibl-v1]');
    const pmrem = new THREE.PMREMGenerator(scene.renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), PMREM_SIGMA).texture;
    pmrem.dispose();
    if (!envTex) fail('ibl: PMREM produced no environment texture [ibl-v1]');
    const all = [];
    scene.threeScene.traverse((o) => {
      const ms = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of ms) if (m) all.push(m);
    });
    const named = (n) => all.filter((m) => m && m.name === n);
    const eyeSeen = named(EYE_MAT);
    const eyeMats = [...new Set(eyeSeen)];
    if (!eyeMats.length) fail('ibl: eye material ' + EYE_MAT + ' not found (anatomy drift?) [ibl-v1]');
    if (eyeMats.length !== 1) fail('ibl: eye material unique count ' + eyeMats.length + ' (want 1 shared across 4 actors) [ibl-v1]');
    const eye = eyeMats[0];
    if (!eye.isMeshStandardMaterial || eye.isMeshPhysicalMaterial) fail('ibl: eye is not a plain MeshStandardMaterial (upgrade refused; keeps darkDirectional eligibility) [ibl-v1]');
    if (eye.transparent || eye.opacity !== 1 || eye.alphaTest !== 0) fail('ibl: eye globe must stay opaque (no alpha wash) [ibl-v1]');
    if (!eye.map) fail('ibl: eye iris map missing; refusing (no brighter pupil from washing it white) [ibl-v1]');
    const lb = [];
    for (const n of LASH_BROW) {
      const got = [...new Set(named(n))];
      if (!got.length) fail('ibl: ' + n + ' missing (lash/brow preservation cannot be proven) [ibl-v1]');
      for (const m of got) lb.push(m);
    }
    const preEnv = all.filter((m) => m && m.envMap);
    if (preEnv.length) fail('ibl: sealed ward already carries ' + preEnv.length + ' envMap bindings (global-wash precondition drift?) [ibl-v1]');
    const hex = (c) => (c ? c.getHexString() : null);
    const eyeBefore = { roughness: eye.roughness, metalness: eye.metalness, color: hex(eye.color), emissive: hex(eye.emissive), map: !!eye.map, transparent: eye.transparent, opacity: eye.opacity, alphaTest: eye.alphaTest };
    const lbBefore = lb.map((m) => m.name + ':' + m.roughness + ':' + m.alphaTest + ':' + hex(m.color)).sort();
    for (const m of [eye, ...lb]) {
      m.envMap = envTex;
      m.envMapRotation.set(0, 0, 0);
      m.envMapIntensity = ENV_INTENSITY;
      m.needsUpdate = true;
    }
    if (eye.roughness !== eyeBefore.roughness) fail('ibl: eye roughness changed (one-factor violation; this lane never rewrites roughness) [ibl-v1]');
    if (!eye.map || eye.transparent || eye.opacity !== 1 || eye.alphaTest !== 0) fail('ibl: optical guard tripped after write (map/alpha changed) [ibl-v1]');
    if (hex(eye.color) !== eyeBefore.color) fail('ibl: iris color changed (wash refused) [ibl-v1]');
    if (hex(eye.emissive) !== eyeBefore.emissive) fail('ibl: emissive changed (wash refused) [ibl-v1]');
    if (eye.metalness !== eyeBefore.metalness) fail('ibl: metalness changed (one-factor violation) [ibl-v1]');
    const lbAfter = lb.map((m) => m.name + ':' + m.roughness + ':' + m.alphaTest + ':' + hex(m.color)).sort();
    if (lbAfter.join('|') !== lbBefore.join('|')) fail('ibl: lash/brow base values changed (must stay untouched except envMap) [ibl-v1]');
    const positive = [eye.name, ...lb.map((m) => m.name)].sort();
    const untouched = [...new Set(all.map((m) => m && m.name).filter(Boolean))].filter((n) => positive.indexOf(n) === -1).sort();
    const leaked = all.filter((m) => m && m.envMap && positive.indexOf(m.name) === -1);
    if (leaked.length) fail('ibl: envMap leaked onto ' + leaked.length + ' untracked materials (walls/room wash refused) [ibl-v1]');
    return Object.freeze({ treatment: 'ibl-v1', source: 'RoomEnvironment', pmremSigma: PMREM_SIGMA, envMapIntensity: ENV_INTENSITY, envMapRotation: [0, 0, 0], sharedEyeInstances: eyeSeen.length, uniqueEye: eyeMats.length, eyeBefore: Object.freeze(eyeBefore), positive: Object.freeze(positive), untouched: Object.freeze(untouched) });
  })(); /* IBL-V1 */
  scene.setWorkload('dense-motion');`;

const WARD_RECEIPT_NEW = `    diagnostic: RASTERS[RASTER_NAME].diagnostic,
    ibl: Object.freeze({ arm: 'ibl-v1', slots: Object.freeze(['mat_makeclothes_library_eyes_peds_anxious_parent', 'aisha_sourcebake_lash_mat', 'aisha_sourcebake_brow_mat']), envMapIntensity: 0.3, pmremSigma: 0.04, source: ibl }), /* IBL-V1 witness (top-level; stock drivers ignore unknown fields) */`;

// Exact-substring counter (single implementation).
function countOcc(haystack, needle) {
  let n = 0;
  let i = 0;
  for (;;) {
    const j = haystack.indexOf(needle, i);
    if (j === -1) return n;
    n++;
    i = j + needle.length;
  }
}

function applyWard(text) {
  const cnt = countOcc;
  if (cnt(text, IMPORT_OLD) !== 1) throw new Error('ward anchor drift import (want exactly 1)');
  if (cnt(text, WARD_CALL_OLD) !== 1) throw new Error('ward anchor drift ward-call (want exactly 1)');
  if (cnt(text, WARD_RECEIPT_OLD) !== 1) throw new Error('ward anchor drift ward-receipt (want exactly 1)');
  for (const keep of WARD_PRESERVE) {
    if (!text.includes(keep)) throw new Error(`ward: preservation anchor lost: ${keep}`);
  }
  for (const bad of WARD_FORBIDDEN) {
    if (text.includes(bad)) throw new Error(`ward: forbidden construct already present: ${bad}`);
  }
  if (text.includes('IBL-V1') || text.includes('ibl-v1')) {
    throw new Error('ward: already patched (refusing double-apply)');
  }
  if (!text.includes('fourActor: scene.actorStudy') && !text.includes('skeletonWitness')) {
    throw new Error('ward: not a staged four-actor copy (refusing sealed 1-actor input)');
  }
  const fetchBefore = cnt(text, 'fetch(');
  text = text.replace(IMPORT_OLD, IMPORT_NEW)
    .replace(WARD_CALL_OLD, WARD_CALL_NEW)
    .replace(WARD_RECEIPT_OLD, WARD_RECEIPT_NEW);
  for (const keep of WARD_PRESERVE) {
    if (!text.includes(keep)) throw new Error(`ward: preservation anchor lost after transform: ${keep}`);
  }
  for (const bad of WARD_FORBIDDEN) {
    if (text.includes(bad)) throw new Error(`ward: forbidden construct introduced: ${bad}`);
  }
  if (cnt(text, 'fetch(') !== fetchBefore) {
    throw new Error('ward: fetch count changed (no transport may be added)');
  }
  if (cnt(text, 'IBL-V1') !== 4) throw new Error(`ward: marker count drift (want 4 IBL-V1 sites, got ${cnt(text, 'IBL-V1')})`);
  if (cnt(text, 'ibl-v1') < 10) throw new Error('ward: fail-id count drift (want >=10 ibl-v1 fail ids)');
  // Positive registry: exactly the three pinned slots receive envMap via the
  // shared treatment block (eye once + lash/brow pair).
  for (const slot of ['mat_makeclothes_library_eyes_peds_anxious_parent', 'aisha_sourcebake_lash_mat', 'aisha_sourcebake_brow_mat']) {
    if (!text.includes(slot)) throw new Error(`ward: pinned slot missing after transform: ${slot}`);
  }
  return text;
}

const args = process.argv.slice(2);
const get = (k) => {
  const i = args.indexOf(k);
  return i === -1 ? null : (args[i + 1] ?? null);
};

try {
  if (!args.includes('--ward')) throw new Error('usage: --ward --in FILE (--out FILE | --check)');
  const fin = get('--in');
  if (!fin) throw new Error('usage: --in FILE required');
  const src = fs.readFileSync(fin, 'utf8');
  if (args.includes('--check')) {
    const counts = {
      import: countOcc(src, IMPORT_OLD),
      call: countOcc(src, WARD_CALL_OLD),
      receipt: countOcc(src, WARD_RECEIPT_OLD),
    };
    console.log(JSON.stringify({ scope: 'ibl-ward-check', in: fin, counts }));
    process.exit(counts.import === 1 && counts.call === 1 && counts.receipt === 1 ? 0 : 1);
  }
  const fout = get('--out');
  if (!fout) throw new Error('usage: --ward --in FILE --out FILE');
  if (fin === fout) throw new Error('refusing to patch in place (private copy only)');
  fs.writeFileSync(fout, applyWard(src));
  console.log(JSON.stringify({ scope: 'ibl-ward-apply', in: fin, out: fout, treatment: 'ibl-v1' }));
} catch (e) {
  console.error(`apply-ibl-overlay: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
