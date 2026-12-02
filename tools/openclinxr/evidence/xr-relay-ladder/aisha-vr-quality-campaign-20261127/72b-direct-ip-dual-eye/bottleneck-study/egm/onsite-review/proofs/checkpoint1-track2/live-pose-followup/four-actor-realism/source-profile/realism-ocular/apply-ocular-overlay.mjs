// apply-ocular-overlay.mjs — fail-closed OCULAR-V1 lab overlay.
// Scope: four-actor-realism/source-profile/realism-ocular only. Patches
// PRIVATE copies only (per-job TMPDIR or staged MAC-lane copies). Sealed
// trees and stock live files are read-only inputs; never patched in place.
// No full sealed sources are stored in tracked artifacts: this file holds
// exact anchors + replacements only.
//
// Treatment (source-only eye-roughness, one factor):
//   - Ward-page-only change: after sealed applyDetailProfile('high'), set the
//     single shared eye-globe material
//     'mat_makeclothes_library_eyes_peds_anxious_parent' roughness 0.5->0.1.
//     This reuses the minimax EYE_ROUGHNESS=0.1 convention
//     (origin/claude/minimax-skin-station b72bd4c08; diagnosis 2ccc37328:
//     grey pupil = env specular lobe on roughness 0.5, one MeshStandardMaterial
//     for cornea+iris, F0 0.04, no cornea mesh).
//   - The repo ocular/treatment.ts
//     (origin/codex/humanoid-lod@89c34be9,
//     tools/openclinxr/evidence/makehuman-meshopt-study/station-parity/two-view/ocular/treatment.ts)
//     is INCOMPATIBLE here and is NOT applied: it requires a separate W2 globe
//     named 'Human.low-poly W2 portable' with map+normal+roughness maps and
//     opaque 'Eyelashes' (roughness .75). The Ward actor
//     (aisha-coverage-cards.glb 772f6fcf...) has ONE eye mesh
//     (makeclothes_library_eyes_low_poly_..._mesh, mat 12, opaque, roughness
//     0.5) and MASK A2C sourcebake brow/lash cards (roughness 0.9). No separate
//     cornea exists, and the Ward has no IBL/envMap (Hemisphere+Ambient+key+
//     fill+rim directionals only), so a MeshPhysicalMaterial clearcoat would
//     also lose darkDirectional eligibility (sealed guard skips clearcoat).
//     Verdict: document + smallest authored option (this scalar), per brief L2.
//   - Only roughness changes. Iris map, color, emissive, metalness, alpha,
//     transparency, lash/brow materials, lights, shadows, MSAA untouched.
//     Optical guard: refuse when the iris map is absent (no brighter pupil
//     from washing it white) and assert color/emissive/alpha identical after
//     the write.
//
// Modes:
//   node apply-ocular-overlay.mjs --ward --in FILE --out FILE
//     Insert the ocular call + receipt witness into a PRIVATE staged
//     ward.mjs.4 copy (requires four-actor staging, the 4x fail-closed guard,
//     2048/s2 shadows, high detail). Refuses double-apply.
//   node apply-ocular-overlay.mjs --ward --in FILE --check
//     Audit anchors (exit 0/1, JSON counts, no writes).
import fs from 'node:fs';

// ---- ward-page anchors (PRIVATE staged ward.mjs.4 copy, post four-actor
// overlay; each must occur exactly once) ----
const WARD_CALL_OLD = `  scene.applyDetailProfile('high');
  scene.setWorkload('dense-motion');`;
const WARD_RECEIPT_OLD = `    diagnostic: RASTERS[RASTER_NAME].diagnostic,`;

// Fail-closed preservation anchors: the 4x bind + guard, live 2048/s2
// shadows, high detail, four-actor staging, brow/lash + darkDirectional path.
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

// Strings this overlay must never introduce (source-only, material-only:
// no physical upgrade, no IBL/env, no new lights, no transport). Checked as
// construction patterns (not bare words: the guard fail-messages below name
// the refused upgrade in prose). fetch() parity is checked separately
// because the sealed page already fetches /raster.json once.
const WARD_FORBIDDEN = Object.freeze([
  'new THREE.MeshPhysicalMaterial',
  'MeshPhysicalMaterial(',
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

const WARD_CALL_NEW = `  scene.applyDetailProfile('high');
  /* OCULAR-V1 (private lab overlay; eye roughness 0.1, after high detail, before the 4x bind) */
  const ocular = (() => {
    const EYE_MAT = 'mat_makeclothes_library_eyes_peds_anxious_parent';
    const LASH_MATS = ['aisha_sourcebake_lash_mat', 'aisha_sourcebake_brow_mat'];
    const EYE_ROUGHNESS = 0.1;
    const seen = [];
    scene.threeScene.traverse((o) => {
      const ms = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of ms) if (m && m.name === EYE_MAT) seen.push(m);
    });
    const mats = [...new Set(seen)];
    if (!mats.length) fail('ocular: eye material ' + EYE_MAT + ' not found (anatomy drift?) [ocular-v1]');
    if (mats.length !== 1) fail('ocular: eye material unique count ' + mats.length + ' (want 1 shared across 4 actors) [ocular-v1]');
    const m = mats[0];
    if (!m.isMeshStandardMaterial || m.isMeshPhysicalMaterial) fail('ocular: eye is not a plain MeshStandardMaterial (upgraded-material refused; keeps darkDirectional eligibility) [ocular-v1]');
    if (m.transparent || m.opacity !== 1 || m.alphaTest !== 0) fail('ocular: eye globe must stay opaque (no alpha wash) [ocular-v1]');
    if (!m.map) fail('ocular: eye iris map missing; refusing (no brighter pupil from washing it white) [ocular-v1]');
    const hex = (c) => (c ? c.getHexString() : null);
    const before = { roughness: m.roughness, metalness: m.metalness, color: hex(m.color), emissive: hex(m.emissive), map: !!m.map, transparent: m.transparent, opacity: m.opacity, alphaTest: m.alphaTest };
    const lashScan = () => {
      const rows = [];
      scene.threeScene.traverse((o) => {
        const ms = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
        for (const mm of ms) if (mm && LASH_MATS.indexOf(mm.name) !== -1) rows.push(mm.name + ':' + mm.roughness + ':' + mm.alphaTest);
      });
      return rows.sort();
    };
    const lashBefore = lashScan();
    if (!lashBefore.length) fail('ocular: lash/brow cards missing (lash preservation cannot be proven) [ocular-v1]');
    m.roughness = EYE_ROUGHNESS;
    m.needsUpdate = true;
    if (m.roughness !== EYE_ROUGHNESS) fail('ocular: roughness write refused [ocular-v1]');
    if (!m.map || m.transparent || m.opacity !== 1 || m.alphaTest !== 0) fail('ocular: optical guard tripped after write (map/alpha changed) [ocular-v1]');
    if (hex(m.color) !== before.color) fail('ocular: iris color changed (wash refused) [ocular-v1]');
    if (hex(m.emissive) !== before.emissive) fail('ocular: emissive changed (wash refused) [ocular-v1]');
    if (m.metalness !== before.metalness) fail('ocular: metalness changed (one-factor violation) [ocular-v1]');
    const lashAfter = lashScan();
    if (lashAfter.join('|') !== lashBefore.join('|')) fail('ocular: lash/brow materials changed (must stay untouched) [ocular-v1]');
    return Object.freeze({ treatment: 'ocular-v1', material: EYE_MAT, sharedInstances: seen.length, unique: mats.length, before: Object.freeze(before), after: Object.freeze({ roughness: m.roughness, metalness: m.metalness, color: hex(m.color), emissive: hex(m.emissive), map: !!m.map, transparent: m.transparent, opacity: m.opacity, alphaTest: m.alphaTest }), lashPreserved: Object.freeze(lashBefore) });
  })(); /* OCULAR-V1 */
  scene.setWorkload('dense-motion');`;

const WARD_RECEIPT_NEW = `    diagnostic: RASTERS[RASTER_NAME].diagnostic,
    ocular: Object.freeze({ arm: 'ocular-v1', eye: 'mat_makeclothes_library_eyes_peds_anxious_parent', roughness: 0.1, source: ocular }), /* OCULAR-V1 witness (top-level; stock driver ignores unknown fields) */`;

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

function applyWard(text) {
  for (const [id, old] of [['ward-call', WARD_CALL_OLD], ['ward-receipt', WARD_RECEIPT_OLD]]) {
    if (countOccurrences(text, old) !== 1) throw new Error(`ward anchor drift ${id} (want exactly 1)`);
  }
  for (const keep of WARD_PRESERVE) {
    if (!text.includes(keep)) throw new Error(`ward: preservation anchor lost: ${keep}`);
  }
  for (const bad of WARD_FORBIDDEN) {
    if (text.includes(bad)) throw new Error(`ward: forbidden construct already present: ${bad}`);
  }
  if (text.includes('OCULAR-V1') || text.includes('setOcular') || text.includes('ocular-v1')) {
    throw new Error('ward: already patched (refusing double-apply)');
  }
  if (!text.includes('fourActor: scene.actorStudy') && !text.includes('skeletonWitness:')) {
    throw new Error('ward: not a staged four-actor copy (refusing sealed 1-actor input)');
  }
  const fetchBefore = countOccurrences(text, 'fetch(');
  text = text.replace(WARD_CALL_OLD, WARD_CALL_NEW).replace(WARD_RECEIPT_OLD, WARD_RECEIPT_NEW);
  for (const keep of WARD_PRESERVE) {
    if (!text.includes(keep)) throw new Error(`ward: preservation anchor lost after transform: ${keep}`);
  }
  for (const bad of WARD_FORBIDDEN) {
    if (text.includes(bad)) throw new Error(`ward: forbidden construct introduced: ${bad}`);
  }
  if (countOccurrences(text, 'fetch(') !== fetchBefore) {
    throw new Error('ward: fetch count changed (no transport may be added)');
  }
  if (countOccurrences(text, 'OCULAR-V1') !== 3) {
    throw new Error('ward: marker count drift (want 3 OCULAR-V1 sites)');
  }
  if (countOccurrences(text, 'ocular-v1') !== 14) {
    throw new Error('ward: fail-id count drift (want 14 ocular-v1 fail ids)');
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
  if (!fin) throw new Error('usage: --in FILE (--out FILE | --check)');
  const src = fs.readFileSync(fin, 'utf8');
  if (args.includes('--check')) {
    const counts = {
      call: countOccurrences(src, WARD_CALL_OLD),
      receipt: countOccurrences(src, WARD_RECEIPT_OLD),
    };
    console.log(JSON.stringify({ scope: 'ocular-ward-check', in: fin, counts }));
    process.exit(counts.call === 1 && counts.receipt === 1 ? 0 : 1);
  }
  const fout = get('--out');
  if (!fout) throw new Error('usage: --ward --in FILE --out FILE');
  fs.writeFileSync(fout, applyWard(src));
  console.log(JSON.stringify({ scope: 'ocular-ward-apply', in: fin, out: fout, treatment: 'ocular-v1' }));
} catch (e) {
  console.error(`apply-ocular-overlay: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
