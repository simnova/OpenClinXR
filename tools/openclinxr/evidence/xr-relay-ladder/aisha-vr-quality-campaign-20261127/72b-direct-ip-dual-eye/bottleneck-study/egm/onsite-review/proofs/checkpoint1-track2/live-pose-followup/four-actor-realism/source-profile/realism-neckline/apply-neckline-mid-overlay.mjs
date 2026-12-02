// apply-neckline-mid-overlay.mjs — fail-closed NECKLINE-MID-V1 lab overlay.
// Scope: four-actor-realism/source-profile/realism-neckline only. Patches
// PRIVATE copies only (per-job TMPDIR or staged MAC-lane copies). Sealed
// trees and stock live files are read-only inputs; never patched in place.
// No full sealed sources are stored in tracked artifacts: this file holds
// exact anchors + replacements only.
//
// Purpose: definitive causal attribution for the purple collar-boundary
// patches (results.json verdict: mesh_aperture_collar_boundary SELECTED).
// Same fixture as the ocular lane (same four rigs, same pose/lighting/gaze,
// same 1792x1792/eye coded output, real 4x MSAA bind, full Ward): one change
// per arm, at page init only (no per-frame geometry processing).
//
// Modes (patch-time --mode):
//   class  unlit mesh-class solids: shirt red / skin green / hidden blue
//          (hidden forced opaque so its extent is visible; under-shirt hidden
//          stays occluded by depth). A see-through collar aperture renders as
//          background/wall, distinct from all three class colors.
//   iso    shirt-hidden collar isolation: the 4 shirt meshes are hidden at
//          load; body renders lit as usual. Residual purple/wall pixels must
//          come from the body partition (hidden discard), not the shirt.
//
// Modes:
//   node apply-neckline-mid-overlay.mjs --mid --mode class|iso --in FILE --out FILE
//   node apply-neckline-mid-overlay.mjs --mid --mode class|iso --in FILE --check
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

// Strings this overlay must never introduce (material-ID only: unlit solids /
// visibility flags, no physical upgrade, no IBL/env, no new lights, no
// transport). Checked as construction patterns. NOTE: `new
// THREE.MeshBasicMaterial` is the diagnostic mechanism itself (unlit,
// lighting-invariant by design) and is therefore NOT forbidden.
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

const WARD_CALL_NEW_CLASS = `  scene.applyDetailProfile('high');
  /* NECKLINE-MID-V1:class (private lab overlay; unlit mesh-class solids for collar-aperture attribution, after high detail, before the 4x bind) */
  const necklineMid = (() => {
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
    if (!seen.has(SHIRT_MAT)) fail('neckline-mid: shirt material not found (anatomy drift?) [neckline-mid-v1]');
    if (!seen.has(SKIN_MAT)) fail('neckline-mid: skin material not found (anatomy drift?) [neckline-mid-v1]');
    const hiddenNames = [...seen.keys()].filter((n) => n.indexOf(HIDDEN_PREFIX) === 0);
    if (hiddenNames.length !== 7) fail('neckline-mid: hidden material count ' + hiddenNames.length + ' (want exactly 7) [neckline-mid-v1]');
    for (const [name, m] of seen) {
      if (!m.isMeshStandardMaterial) fail('neckline-mid: target ' + name + ' is not MeshStandardMaterial [neckline-mid-v1]');
    }
    const solid = (hex) => new THREE.MeshBasicMaterial({ color: hex, side: THREE.DoubleSide });
    const shirtSolid = solid(0xff0000);
    const skinSolid = solid(0x00ff00);
    const hiddenSolid = solid(0x0000ff);
    scene.threeScene.traverse((o) => {
      const ms = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      if (!ms.length) return;
      let changed = false;
      const next = ms.map((m) => {
        if (!m || !m.name) return m;
        if (m.name === SHIRT_MAT) { changed = true; return shirtSolid; }
        if (m.name === SKIN_MAT) { changed = true; return skinSolid; }
        if (m.name.indexOf(HIDDEN_PREFIX) === 0) { changed = true; return hiddenSolid; }
        return m;
      });
      if (changed) o.material = Array.isArray(o.material) ? next : next[0];
    });
    return Object.freeze({ treatment: 'neckline-mid-v1', mode: 'class', targets: Object.freeze([...seen.keys()].sort()) });
  })(); /* NECKLINE-MID-V1:class */
  scene.setWorkload('dense-motion');`;

const WARD_CALL_NEW_ISO = `  scene.applyDetailProfile('high');
  /* NECKLINE-MID-V1:iso (private lab overlay; shirt-hidden collar isolation, after high detail, before the 4x bind) */
  const necklineMid = (() => {
    const SHIRT_MAT = 'mat_makeclothes_library_toigo_t_shirt';
    let shirtMeshes = 0;
    scene.threeScene.traverse((o) => {
      const ms = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of ms) {
        if (m && m.name === SHIRT_MAT) { o.visible = false; shirtMeshes++; break; }
      }
    });
    if (shirtMeshes !== 4) fail('neckline-mid: shirt meshes hidden ' + shirtMeshes + ' (want exactly 4, one per rig) [neckline-mid-v1]');
    return Object.freeze({ treatment: 'neckline-mid-v1', mode: 'iso-shirt-hidden', shirtMeshes: shirtMeshes });
  })(); /* NECKLINE-MID-V1:iso */
  scene.setWorkload('dense-motion');`;

const WARD_RECEIPT_NEW = `    diagnostic: RASTERS[RASTER_NAME].diagnostic,
    necklineMid: Object.freeze({ arm: 'neckline-mid-v1', mode: MID_MODE_TOKEN, source: necklineMid }), /* NECKLINE-MID-V1 witness (top-level; stock driver ignores unknown fields) */`;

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

function applyMid(text, mode) {
  const callNew = mode === 'class' ? WARD_CALL_NEW_CLASS : WARD_CALL_NEW_ISO;
  for (const [id, old] of [['mid-call', WARD_CALL_OLD], ['mid-receipt', WARD_RECEIPT_OLD]]) {
    if (countOccurrences(text, old) !== 1) throw new Error(`mid anchor drift ${id} (want exactly 1)`);
  }
  for (const keep of WARD_PRESERVE) {
    if (!text.includes(keep)) throw new Error(`mid: preservation anchor lost: ${keep}`);
  }
  for (const bad of WARD_FORBIDDEN) {
    if (text.includes(bad)) throw new Error(`mid: forbidden construct already present: ${bad}`);
  }
  if (text.includes('NECKLINE-MID-V1') || text.includes('neckline-mid-v1')) {
    throw new Error('mid: already patched (refusing double-apply)');
  }
  if (!text.includes('fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },') && !text.includes('skeletonWitness:')) {
    throw new Error('mid: not a staged four-actor copy (refusing sealed 1-actor input)');
  }
  const fetchBefore = countOccurrences(text, 'fetch(');
  text = text.replace(WARD_CALL_OLD, callNew)
    .replace(WARD_RECEIPT_OLD, WARD_RECEIPT_NEW.replaceAll('MID_MODE_TOKEN', `'${mode === 'class' ? 'class' : 'iso-shirt-hidden'}'`));
  for (const keep of WARD_PRESERVE) {
    if (!text.includes(keep)) throw new Error(`mid: preservation anchor lost after transform: ${keep}`);
  }
  for (const bad of WARD_FORBIDDEN) {
    if (text.includes(bad)) throw new Error(`mid: forbidden construct introduced: ${bad}`);
  }
  if (countOccurrences(text, 'fetch(') !== fetchBefore) {
    throw new Error('mid: fetch count changed (no transport may be added)');
  }
  if (countOccurrences(text, 'NECKLINE-MID-V1') !== 3) {
    throw new Error('mid: marker count drift (want 3 NECKLINE-MID-V1 sites)');
  }
  const tagWant = mode === 'class' ? 6 : 3;
  if (countOccurrences(text, 'neckline-mid-v1') !== tagWant) {
    throw new Error(`mid: fail-id count drift (want ${tagWant} neckline-mid-v1 sites for mode ${mode})`);
  }
  return text;
}

const args = process.argv.slice(2);
const get = (k) => {
  const i = args.indexOf(k);
  return i === -1 ? null : (args[i + 1] ?? null);
};

try {
  if (!args.includes('--mid')) throw new Error('usage: --mid --mode class|iso --in FILE (--out FILE | --check)');
  const mode = get('--mode');
  if (mode !== 'class' && mode !== 'iso') throw new Error('usage: --mode must be class|iso');
  const fin = get('--in');
  if (!fin) throw new Error('usage: --in FILE (--out FILE | --check)');
  const src = fs.readFileSync(fin, 'utf8');
  if (args.includes('--check')) {
    const counts = {
      call: countOccurrences(src, WARD_CALL_OLD),
      receipt: countOccurrences(src, WARD_RECEIPT_OLD),
    };
    console.log(JSON.stringify({ scope: 'neckline-mid-check', mode, in: fin, counts }));
    process.exit(counts.call === 1 && counts.receipt === 1 ? 0 : 1);
  }
  const fout = get('--out');
  if (!fout) throw new Error('usage: --mid --mode class|iso --in FILE --out FILE');
  fs.writeFileSync(fout, applyMid(src, mode));
  console.log(JSON.stringify({ scope: 'neckline-mid-apply', mode, in: fin, out: fout, treatment: 'neckline-mid-v1' }));
} catch (e) {
  console.error(`apply-neckline-mid-overlay: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
