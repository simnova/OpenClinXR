// apply-neckline-candidate-overlay.mjs — fail-closed NECKLINE-CANDIDATE-V1 applier.
// Scope: four-actor-realism/source-profile/realism-neckline only. Patches
// PRIVATE copies only (per-job TMPDIR or staged MAC-lane copies). Sealed
// trees and stock live files are read-only inputs; never patched in place.
// No full sealed sources are stored in tracked artifacts: this file holds
// exact anchors + replacements only.
//
// Treatment: point the private staged ward page at the private candidate GLB
// (18 hidden->skin collar-boundary triangles, indices only; vertex pools,
// morph targets, skinning, rig, lights, shadows, MSAA untouched) served on a
// private /neckline-candidate.glb route. The candidate file itself is staged
// by run-neckline-ab.sh (CPU build + converter diff); this overlay only
// rewires the two pinned constants plus a receipt witness. Static asset swap
// at load (prepareAishaAssets loads ACTOR_ROUTE once): zero per-frame cost,
// no per-frame geometry processing.
//
// Modes:
//   node apply-neckline-candidate-overlay.mjs --candidate --glb-sha SHA --glb-bytes N --in FILE --out FILE
//   node apply-neckline-candidate-overlay.mjs --candidate --in FILE --check
import fs from 'node:fs';

const STOCK_ROUTE = `const ACTOR_ROUTE = '/aisha-coverage-cards.glb';`;
const STOCK_SHA = `const ACTOR_SHA256 = '772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0';`;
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

// Strings this overlay must never introduce (asset swap only: no physical
// upgrade, no IBL/env, no new lights, no transport).
const WARD_FORBIDDEN = Object.freeze([
  'new THREE.MeshPhysicalMaterial',
  'MeshPhysicalMaterial(',
  'new THREE.MeshStandardMaterial',
  'new THREE.MeshBasicMaterial',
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

function applyCandidate(text, sha, bytes, triangleCount) {
  if (!Number.isSafeInteger(triangleCount) || triangleCount < 1) throw new Error("invalid triangle count");
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error('candidate: --glb-sha must be 64 hex chars');
  if (!/^[0-9]+$/.test(bytes) || Number(bytes) <= 0) throw new Error('candidate: --glb-bytes must be a positive integer');
  for (const [id, old] of [['candidate-route', STOCK_ROUTE], ['candidate-sha', STOCK_SHA], ['candidate-receipt', WARD_RECEIPT_OLD]]) {
    if (countOccurrences(text, old) !== 1) throw new Error(`candidate anchor drift ${id} (want exactly 1)`);
  }
  for (const keep of WARD_PRESERVE) {
    if (!text.includes(keep)) throw new Error(`candidate: preservation anchor lost: ${keep}`);
  }
  for (const bad of WARD_FORBIDDEN) {
    if (text.includes(bad)) throw new Error(`candidate: forbidden construct already present: ${bad}`);
  }
  if (text.includes('NECKLINE-CANDIDATE-V1') || text.includes('neckline-candidate-v1')) {
    throw new Error('candidate: already patched (refusing double-apply)');
  }
  if (!text.includes('fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },') && !text.includes('skeletonWitness:')) {
    throw new Error('candidate: not a staged four-actor copy (refusing sealed 1-actor input)');
  }
  const fetchBefore = countOccurrences(text, 'fetch(');
  text = text
    .replace(STOCK_ROUTE, `const ACTOR_ROUTE = '/neckline-candidate.glb'; /* NECKLINE-CANDIDATE-V1 route (private lab candidate; pinned stock route untouched on disk) */`)
    .replace(STOCK_SHA, `const ACTOR_SHA256 = '${sha}'; /* NECKLINE-CANDIDATE-V1 sha (candidate bytes ${bytes}, recorded in custody; stock pin untouched on disk) */`)
    .replace(WARD_RECEIPT_OLD, `    diagnostic: RASTERS[RASTER_NAME].diagnostic,
    necklineCandidate: Object.freeze({ arm: 'neckline-candidate-v1', trianglesMoved: ${triangleCount}, collarSides: 2, vertexPoolsUntouched: true, perFrameCost: 'none' }), /* NECKLINE-CANDIDATE-V1 witness (top-level; stock driver ignores unknown fields) */`);
  for (const keep of WARD_PRESERVE) {
    if (!text.includes(keep)) throw new Error(`candidate: preservation anchor lost after transform: ${keep}`);
  }
  for (const bad of WARD_FORBIDDEN) {
    if (text.includes(bad)) throw new Error(`candidate: forbidden construct introduced: ${bad}`);
  }
  if (countOccurrences(text, 'fetch(') !== fetchBefore) {
    throw new Error('candidate: fetch count changed (no transport may be added)');
  }
  if (countOccurrences(text, 'NECKLINE-CANDIDATE-V1') !== 3) {
    throw new Error('candidate: marker count drift (want 3 NECKLINE-CANDIDATE-V1 sites)');
  }
  if (countOccurrences(text, 'neckline-candidate-v1') !== 1) {
    throw new Error('candidate: fail-id count drift (want 1 neckline-candidate-v1 site)');
  }
  return text;
}

const args = process.argv.slice(2);
const get = (k) => {
  const i = args.indexOf(k);
  return i === -1 ? null : (args[i + 1] ?? null);
};

try {
  if (!args.includes('--candidate')) throw new Error('usage: --candidate [--glb-sha SHA --glb-bytes N] --in FILE (--out FILE | --check)');
  const fin = get('--in');
  if (!fin) throw new Error('usage: --in FILE (--out FILE | --check)');
  const src = fs.readFileSync(fin, 'utf8');
  if (args.includes('--check')) {
    const counts = {
      route: countOccurrences(src, STOCK_ROUTE),
      sha: countOccurrences(src, STOCK_SHA),
      receipt: countOccurrences(src, WARD_RECEIPT_OLD),
    };
    console.log(JSON.stringify({ scope: 'neckline-candidate-check', in: fin, counts }));
    process.exit(counts.route === 1 && counts.sha === 1 && counts.receipt === 1 ? 0 : 1);
  }
  const sha = get('--glb-sha');
  const bytes = get('--glb-bytes');
  const fout = get('--out');
  const triangleCount = Number(get('--triangle-count') ?? 18);
  if (!sha || !bytes || !fout) throw new Error('usage: --candidate --glb-sha SHA --glb-bytes N --in FILE --out FILE');
  fs.writeFileSync(fout, applyCandidate(src, sha, bytes, triangleCount));
  console.log(JSON.stringify({ scope: 'neckline-candidate-apply', in: fin, out: fout, treatment: 'neckline-candidate-v1', sha, bytes }));
} catch (e) {
  console.error(`apply-neckline-candidate-overlay: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
