// apply-neckline-witness-overlay.mjs — fail-closed NECKLINE-WITNESS-V1 lab overlay.
// Scope: four-actor-realism/source-profile/realism-neckline only. Patches
// PRIVATE copies only (per-job TMPDIR or staged MAC-lane copies). Sealed
// trees and stock live files are read-only inputs; never patched in place.
// No full sealed sources are stored in tracked artifacts: this file holds
// exact anchors + replacements only.
//
// Why this exists: the prior NECKLINE-MID-V1:class and NECKLINE-TRI-ID-V1
// arms replaced hidden-subset materials with opaque MeshBasicMaterial solids
// (transparent:false, depthWrite:true by default). The native hidden
// materials are MASK + baseColorFactor [0,0,0,0] + alphaCutoff 0.5 with no
// baseColorTexture: every fragment discards, writing neither color nor
// depth. An opaque debug clone therefore renders (color+depth) where the true
// hidden surface renders nothing, so a static blue/purple overlap does NOT
// imply causal coverage. The exact 19-triangle index reassignment then
// measured a no-op (tight 3578 / right 11512 px exactly unchanged,
// full-frame delta 1076 px vs the 920 px A/A stability floor). No further
// geometry substitution is supported.
//
// Modes (patch-time --mode; one change per arm, at page init only):
//   hidden-off  hide ONLY the 7 native full-discard hidden meshes per rig
//               (visible=false; castShadow flags, lights, shadows, MSAA,
//               detail, staging untouched). Hidden fragments already discard
//               in color AND in the shadow-depth pass (alphaTest), so removal
//               is a color+depth+shadow no-op: base vs hidden-off must be
//               pixel-identical within the A/A floor, with purple persisting.
//               That closes the loop without ever making discard opaque.
//   tint-class  color-only tint of the two native OPAQUE materials via
//               onBeforeCompile: shirt -> red, skin -> green. The patch runs
//               after #include <opaque_fragment> and rewrites only
//               gl_FragColor.rgb, preserving gl_FragColor.a (alphaTest/
//               discard), depthWrite/depthTest, side, transparent, blending.
//               Hidden materials are untouched (still full-discard), so a
//               collar aperture renders as background/wall, distinct from
//               both class tints.
//
// Modes:
//   node apply-neckline-witness-overlay.mjs --witness --mode hidden-off|tint-class --in FILE --out FILE
//   node apply-neckline-witness-overlay.mjs --witness --mode hidden-off|tint-class --in FILE --check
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

// Strings this overlay must never introduce: no replacement materials
// (the tint arm keeps the native materials and only appends a color line),
// no geometry surgery, no physical upgrade, no IBL/env, no new lights, no
// transport.
const WARD_FORBIDDEN = Object.freeze([
  'new THREE.MeshBasicMaterial',
  'new THREE.MeshPhysicalMaterial',
  'MeshPhysicalMaterial(',
  'new THREE.MeshStandardMaterial',
  'new THREE.BufferGeometry',
  'setAttribute',
  'clearGroups',
  'o.geometry =',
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

const WARD_CALL_NEW_HIDDENOFF = `  scene.applyDetailProfile('high');
  /* NECKLINE-WITNESS-V1:hidden-off (private lab overlay; hide only the fully-discarded hidden meshes, after high detail, before the 4x bind) */
  const necklineWitness = (() => {
    const HIDDEN_PREFIX = 'openclinxr_hidden';
    const seen = new Set();
    scene.threeScene.traverse((o) => {
      const ms = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of ms) { if (m && m.name && m.name.indexOf(HIDDEN_PREFIX) === 0) seen.add(m.name); }
    });
    if (seen.size !== 7) fail('neckline-witness: hidden material count ' + seen.size + ' (want exactly 7) [neckline-witness-v1]');
    for (const name of [...seen]) {
      let found = null;
      scene.threeScene.traverse((o) => {
        const ms = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
        for (const m of ms) { if (m && m.name === name && !found) found = m; }
      });
      if (!found || !found.isMeshStandardMaterial) fail('neckline-witness: target ' + name + ' is not MeshStandardMaterial [neckline-witness-v1]');
      if (found.transparent !== false) fail('neckline-witness: target ' + name + ' is not opaque-blended (discard semantics drift?) [neckline-witness-v1]');
      if (!(found.alphaTest > 0)) fail('neckline-witness: target ' + name + ' has no alphaTest (discard semantics drift?) [neckline-witness-v1]');
    }
    let hiddenMeshes = 0;
    scene.threeScene.traverse((o) => {
      const ms = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of ms) {
        if (m && m.name && m.name.indexOf(HIDDEN_PREFIX) === 0) { o.visible = false; hiddenMeshes++; break; }
      }
    });
    if (hiddenMeshes !== 28) fail('neckline-witness: hidden meshes hidden ' + hiddenMeshes + ' (want exactly 28 = 7 prims x 4 rigs) [neckline-witness-v1]');
    return Object.freeze({ treatment: 'neckline-witness-v1', mode: 'hidden-off', hiddenMaterials: Object.freeze([...seen].sort()), hiddenMeshes: hiddenMeshes });
  })(); /* NECKLINE-WITNESS-V1:hidden-off */
  scene.setWorkload('dense-motion');`;

const WARD_CALL_NEW_TINT = `  scene.applyDetailProfile('high');
  /* NECKLINE-WITNESS-V1:tint-class (private lab overlay; color-only tint of native opaque shirt/skin, hidden untouched, after high detail, before the 4x bind) */
  const necklineWitness = (() => {
    const SHIRT_MAT = 'mat_makeclothes_library_toigo_t_shirt';
    const SKIN_MAT = 'mpfb_skin_peds_anxious_parent';
    const HIDDEN_PREFIX = 'openclinxr_hidden';
    const seen = new Map();
    scene.threeScene.traverse((o) => {
      const ms = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of ms) {
        if (!m || !m.name) continue;
        const hit = m.name === SHIRT_MAT || m.name === SKIN_MAT || m.name.indexOf(HIDDEN_PREFIX) === 0;
        if (hit && !seen.has(m.name)) seen.set(m.name, m);
      }
    });
    if (!seen.has(SHIRT_MAT)) fail('neckline-witness: shirt material not found (anatomy drift?) [neckline-witness-v1]');
    if (!seen.has(SKIN_MAT)) fail('neckline-witness: skin material not found (anatomy drift?) [neckline-witness-v1]');
    const hiddenNames = [...seen.keys()].filter((n) => n.indexOf(HIDDEN_PREFIX) === 0);
    if (hiddenNames.length !== 7) fail('neckline-witness: hidden material count ' + hiddenNames.length + ' (want exactly 7) [neckline-witness-v1]');
    for (const [name, m] of seen) {
      if (!m.isMeshStandardMaterial) fail('neckline-witness: target ' + name + ' is not MeshStandardMaterial [neckline-witness-v1]');
    }
    // Color-only: runs after opaque_fragment, rewrites rgb, keeps alpha
    // (alphaTest/discard), depth, side, transparent, blending untouched.
    // Hidden materials are never touched: they keep full-discard.
    const tint = (m, rgb, key) => {
      m.onBeforeCompile = (sh) => {
        const before = sh.fragmentShader;
        sh.fragmentShader = before.replace('#include <opaque_fragment>', '#include <opaque_fragment>\\n  gl_FragColor = vec4(vec3(' + rgb + '), gl_FragColor.a);');
        if (sh.fragmentShader === before) fail('neckline-witness: opaque_fragment anchor missing (three drift?) [neckline-witness-v1]');
      };
      m.customProgramCacheKey = () => key;
    };
    tint(seen.get(SHIRT_MAT), '1.0, 0.0, 0.0', 'neckline-witness-shirt-v1');
    tint(seen.get(SKIN_MAT), '0.0, 1.0, 0.0', 'neckline-witness-skin-v1');
    return Object.freeze({ treatment: 'neckline-witness-v1', mode: 'tint-class', targets: Object.freeze([SHIRT_MAT, SKIN_MAT]) });
  })(); /* NECKLINE-WITNESS-V1:tint-class */
  scene.setWorkload('dense-motion');`;

const WARD_RECEIPT_NEW = `    diagnostic: RASTERS[RASTER_NAME].diagnostic,
    necklineWitness: Object.freeze({ arm: 'neckline-witness-v1', mode: MODE_TOKEN, source: necklineWitness }), /* NECKLINE-WITNESS-V1 witness (top-level; stock driver ignores unknown fields) */`;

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

function applyWitness(text, mode) {
  const callNew = mode === 'hidden-off' ? WARD_CALL_NEW_HIDDENOFF : WARD_CALL_NEW_TINT;
  for (const [id, old] of [['witness-call', WARD_CALL_OLD], ['witness-receipt', WARD_RECEIPT_OLD]]) {
    if (countOccurrences(text, old) !== 1) throw new Error(`witness anchor drift ${id} (want exactly 1)`);
  }
  for (const keep of WARD_PRESERVE) {
    if (!text.includes(keep)) throw new Error(`witness: preservation anchor lost: ${keep}`);
  }
  for (const bad of WARD_FORBIDDEN) {
    if (text.includes(bad)) throw new Error(`witness: forbidden construct already present: ${bad}`);
  }
  if (text.includes('NECKLINE-WITNESS-V1') || text.includes('neckline-witness-v1')) {
    throw new Error('witness: already patched (refusing double-apply)');
  }
  if (!text.includes('fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },') && !text.includes('skeletonWitness:')) {
    throw new Error('witness: not a staged four-actor copy (refusing sealed 1-actor input)');
  }
  const fetchBefore = countOccurrences(text, 'fetch(');
  text = text.replace(WARD_CALL_OLD, callNew)
    .replace(WARD_RECEIPT_OLD, WARD_RECEIPT_NEW.replaceAll('MODE_TOKEN', `'${mode}'`));
  for (const keep of WARD_PRESERVE) {
    if (!text.includes(keep)) throw new Error(`witness: preservation anchor lost after transform: ${keep}`);
  }
  for (const bad of WARD_FORBIDDEN) {
    if (text.includes(bad)) throw new Error(`witness: forbidden construct introduced: ${bad}`);
  }
  if (countOccurrences(text, 'fetch(') !== fetchBefore) {
    throw new Error('witness: fetch count changed (no transport may be added)');
  }
  if (countOccurrences(text, 'NECKLINE-WITNESS-V1') !== 3) {
    throw new Error('witness: marker count drift (want 3 NECKLINE-WITNESS-V1 sites)');
  }
  const tagWant = 7;
  if (countOccurrences(text, 'neckline-witness-v1') !== tagWant) {
    throw new Error(`witness: fail-id count drift (want ${tagWant} neckline-witness-v1 sites for mode ${mode})`);
  }
  return text;
}

const args = process.argv.slice(2);
const get = (k) => {
  const i = args.indexOf(k);
  return i === -1 ? null : (args[i + 1] ?? null);
};

try {
  if (!args.includes('--witness')) throw new Error('usage: --witness --mode hidden-off|tint-class --in FILE (--out FILE | --check)');
  const mode = get('--mode');
  if (mode !== 'hidden-off' && mode !== 'tint-class') throw new Error('usage: --mode must be hidden-off|tint-class');
  const fin = get('--in');
  if (!fin) throw new Error('usage: --in FILE (--out FILE | --check)');
  const src = fs.readFileSync(fin, 'utf8');
  if (args.includes('--check')) {
    const counts = {
      call: countOccurrences(src, WARD_CALL_OLD),
      receipt: countOccurrences(src, WARD_RECEIPT_OLD),
    };
    console.log(JSON.stringify({ scope: 'neckline-witness-check', mode, in: fin, counts }));
    process.exit(counts.call === 1 && counts.receipt === 1 ? 0 : 1);
  }
  const fout = get('--out');
  if (!fout) throw new Error('usage: --witness --mode MODE --in FILE --out FILE');
  fs.writeFileSync(fout, applyWitness(src, mode));
  console.log(JSON.stringify({ scope: 'neckline-witness-apply', mode, in: fout, out: fout, treatment: 'neckline-witness-v1' }));
} catch (e) {
  console.error(`apply-neckline-witness-overlay: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
