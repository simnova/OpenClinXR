// matched-actor-cpu-check.mjs — CPU-verifiable matched A/B rung: stock 4x
// Aisha (arm A) vs 3x Aisha + Kevin in slot D (arm B). No GPU/browser/ADB/
// network/service runs. No sealed writes, no blob vendoring: the pinned
// Kevin GLB is streamed read-only from local git objects for hash/header
// parse; the Aisha reference GLB is header-parsed read-only from the sealed
// checkout. Per-job temp only.
// Run: node matched-actor-cpu-check.mjs [--json PATH]
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FOUR_ACTOR = path.join(HERE, '..', '..');
const SEALED_CAMPAIGN = process.env.SEALED_CAMPAIGN
  ?? '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127';

function gitTop() {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: HERE, encoding: 'utf8' });
  if (r.status !== 0) throw Error('not inside a git checkout');
  return r.stdout.trim();
}

async function importThree() {
  const sealedJs = path.join(SEALED_CAMPAIGN, '71-quest3-max-reference', 'sdk', 'node_modules', 'three', 'build', 'three.module.js');
  const sealedSk = path.join(SEALED_CAMPAIGN, '71-quest3-max-reference', 'sdk', 'node_modules', 'three', 'examples', 'jsm', 'utils', 'SkeletonUtils.js');
  if (fs.existsSync(sealedJs) && fs.existsSync(sealedSk)) {
    return { THREE: await import(pathToFileURL(sealedJs).href), SkeletonUtils: await import(pathToFileURL(sealedSk).href), from: 'sealed-sdk' };
  }
  const top = gitTop();
  const repoJs = path.join(top, 'node_modules', 'three', 'build', 'three.module.js');
  const repoSk = path.join(top, 'node_modules', 'three', 'examples', 'jsm', 'utils', 'SkeletonUtils.js');
  if (fs.existsSync(repoJs) && fs.existsSync(repoSk)) {
    return { THREE: await import(pathToFileURL(repoJs).href), SkeletonUtils: await import(pathToFileURL(repoSk).href), from: 'repo-node_modules' };
  }
  throw Error('no three module found (sealed sdk or repo node_modules)');
}

const { THREE, SkeletonUtils, from: threeFrom } = await importThree();
const MATCHED = await import('./pinned-matched-runtime.mjs');
const STOCK = await import('../../four-actor-clone-hook.mjs');
const { KEVIN_PIN, MATCHED_AB, MATCHED_WITNESS_NAMES } = MATCHED;
const { FOUR_ACTOR_DEFAULTS } = STOCK;

let failures = 0;
let skipped = 0;
function check(name, cond, detail = '') {
  if (cond) console.log('PASS ' + name + (detail ? ' :: ' + detail : ''));
  else { failures++; console.error('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}
function skip(name, detail = '') {
  skipped++;
  console.log('SKIP ' + name + (detail ? ' :: ' + detail : ''));
}
console.log(`three-from=${threeFrom}`);

// 1. Matched config parity: same slots/transforms as the stock hook, D renamed.
check('cfg-offsets-parity', JSON.stringify(MATCHED_AB.offsets) === JSON.stringify(FOUR_ACTOR_DEFAULTS.offsets), JSON.stringify(MATCHED_AB.offsets));
check('cfg-phases-parity', JSON.stringify(MATCHED_AB.phases) === JSON.stringify(FOUR_ACTOR_DEFAULTS.phases), JSON.stringify(MATCHED_AB.phases));
check('cfg-names-bc', MATCHED_AB.names[0] === 'Aisha-B' && MATCHED_AB.names[1] === 'Aisha-C' && MATCHED_AB.names[2] === 'Kevin', MATCHED_AB.names.join(','));
check('cfg-edge-both', MATCHED_AB.edge === 'both', MATCHED_AB.edge);
check('cfg-kevin-slot', MATCHED_AB.kevinSlot === 2 && MATCHED_AB.kevinRoute === '/kevin-full.glb', `slot=${MATCHED_AB.kevinSlot} route=${MATCHED_AB.kevinRoute}`);
check('cfg-witness-names', JSON.stringify([...MATCHED_WITNESS_NAMES]) === JSON.stringify(['Aisha', 'Aisha-B', 'Aisha-C', 'Kevin']));
check('pin-shape', /^[0-9a-f]{64}$/.test(KEVIN_PIN.sha256) && KEVIN_PIN.bytes === 22723964 && KEVIN_PIN.rig.joints === 137 && KEVIN_PIN.rig.skins === 1 && KEVIN_PIN.rig.meshes === 10, `${KEVIN_PIN.sha256.slice(0, 12)}… ${KEVIN_PIN.bytes}B`);
check('pin-clip', KEVIN_PIN.clip.name === 'ClinicalIdleConversation' && KEVIN_PIN.clip.channels === 411 && Math.abs(KEVIN_PIN.clip.durationSeconds - 3.75) < 1e-9, `${KEVIN_PIN.clip.name} ${KEVIN_PIN.clip.channels}ch`);
check('pin-visemes', KEVIN_PIN.visemes.length === 15 && KEVIN_PIN.visemes.includes('viseme_aa'), KEVIN_PIN.visemes.length + ' targets');

// 2. Exact anchors in sealed sources (read-only; skip if sealed absent).
function readSealed(p) { return fs.readFileSync(p, 'utf8'); }
const CAND = path.join(SEALED_CAMPAIGN, '71-quest3-max-reference', 'candidate');
const WARD = path.join(SEALED_CAMPAIGN, '72b-direct-ip-dual-eye', 'ward');
if (fs.existsSync(path.join(CAND, 'aisha-scene.mjs')) && fs.existsSync(path.join(WARD, 'ward.mjs'))) {
  const sceneSrc = readSealed(path.join(CAND, 'aisha-scene.mjs'));
  const wardSrc = readSealed(path.join(WARD, 'ward.mjs'));
  check('anchor-loader-override', sceneSrc.includes('export async function prepareAishaAssets(actorOverride=null)'));
  check('anchor-override-fallback', sceneSrc.includes('actorOverride ?? SETTINGS.actorURL'));
  check('anchor-gltfloader', sceneSrc.includes('GLTFLoader') && sceneSrc.includes('loadAsync'));
  check('anchor-hair-gate', sceneSrc.includes('hair-material-not-found'), 'override path fails closed on non-Aisha bytes (why Kevin bypasses it)');
  check('anchor-edge-both', sceneSrc.includes("'both'") && sceneSrc.includes('requestedEdgeLook'));
  check('anchor-cloneactor-wire', sceneSrc.includes('options.cloneActor'));
  check('anchor-ward-create', wardSrc.includes('scene = createScene(canvas, { width: WIDTH, height: HEIGHT, antialias: true, allowWorkload: true });'));
  check('anchor-ward-aa4', wardSrc.includes('scene.applySourceAA(4);'));
  check('anchor-ward-shadow', wardSrc.includes('scene.configureShadows(2048, 2, false);'));
  check('anchor-ward-detail', wardSrc.includes("scene.applyDetailProfile('high');"));
  check('anchor-ward-preload', wardSrc.includes('await prepareAishaAssets(ACTOR_ROUTE);'));
  const fourSrc = readSealed(path.join(FOUR_ACTOR, 'four-actor-clone-hook.mjs'));
  check('anchor-stock-hook-shape', fourSrc.includes('export function makeFourActorClone') && fourSrc.includes('cloneActor(options)'));
} else {
  skip('sealed-anchors', 'sealed campaign absent at ' + SEALED_CAMPAIGN);
}

// 3. Pinned Kevin blob: streamed from local git objects only (never written).
const TOP = gitTop();
const gitShow = spawnSync('git', ['-C', TOP, 'show', `${KEVIN_PIN.commit}:${KEVIN_PIN.path}`], { encoding: 'buffer', maxBuffer: 96 * 1024 * 1024 });
check('blob-available', gitShow.status === 0 && gitShow.stdout.length === KEVIN_PIN.bytes, `${gitShow.stdout ? gitShow.stdout.length : -1} bytes`);
const blob = gitShow.stdout ?? Buffer.alloc(0);
const sha = blob.length ? crypto.createHash('sha256').update(blob).digest('hex') : 'missing';
check('blob-sha256', sha === KEVIN_PIN.sha256, sha.slice(0, 16) + '…');
check('blob-magic', blob.length > 4 && blob.subarray(0, 4).toString('ascii') === 'glTF');
let gjson = null;
if (blob.length > 20) {
  const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const jsonLen = dv.getUint32(12, true);
  try { gjson = JSON.parse(blob.subarray(20, 20 + jsonLen).toString('utf8')); } catch {}
}
check('blob-json', !!gjson, gjson ? `jsonLen parsed` : 'unparseable');
if (gjson) {
  check('blob-rig', gjson.skins.length === 1 && gjson.skins[0].joints.length === 137, `skins=${gjson.skins.length} joints=${gjson.skins[0].joints.length}`);
  check('blob-meshes', gjson.meshes.length === 10, `meshes=${gjson.meshes.length}`);
  let tnames = null;
  for (const m of gjson.meshes) for (const p of m.primitives) {
    const tn = (p.extras && p.extras.targetNames) || (m.extras && m.extras.targetNames);
    if (tn && !tnames) tnames = tn;
  }
  const vis = tnames ? tnames.filter((t) => t.startsWith('viseme_')).sort() : [];
  check('blob-visemes', vis.length === 15 && vis.includes('viseme_aa') && JSON.stringify(vis) === JSON.stringify([...KEVIN_PIN.visemes].sort()), vis.slice(0, 3).join(',') + '…');
  const nodeNames = gjson.nodes.map((n) => n.name);
  check('blob-joints', KEVIN_PIN.jointsRequired.every((j) => nodeNames.includes(j)), 'all required joints present');
  const clipEntry = gjson.animations.find((a) => a.name === KEVIN_PIN.clip.name);
  check('blob-clip', !!clipEntry && clipEntry.channels.length === KEVIN_PIN.clip.channels, `channels=${clipEntry ? clipEntry.channels.length : 'none'}`);
  const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const jsonLen = dv.getUint32(12, true);
  const binOff = 20 + jsonLen;
  const binLen = dv.getUint32(binOff, true);
  const bin = blob.subarray(binOff + 8, binOff + 8 + binLen);
  const accMax = (ai) => {
    const a = gjson.accessors[ai], bv = gjson.bufferViews[a.bufferView];
    const bo = (bv.byteOffset || 0) + (a.byteOffset || 0);
    const arr = new Float32Array(bin.buffer, bin.byteOffset + bo, a.count);
    let m = -Infinity; for (let i = 0; i < arr.length; i++) if (arr[i] > m) m = arr[i];
    return m;
  };
  let dur = 0;
  if (clipEntry) for (const s of clipEntry.samplers) { const m = accMax(s.input); if (m > dur) dur = m; }
  check('blob-clip-duration', Math.abs(dur - KEVIN_PIN.clip.durationSeconds) < 0.001, dur.toFixed(4) + 's');
  const matNames = gjson.materials.map((m) => m.name);
  check('blob-kevin-markers', matNames.some((n) => /scrub/i.test(n)) && matNames.some((n) => /mhair02/i.test(n)), matNames.filter((n) => /scrub|mhair/i.test(n)).join(','));
  check('blob-brow-lash', matNames.some((n) => /eyebrow/i.test(n)) && matNames.some((n) => /eyelash/i.test(n)), 'brow+lash mats present');
  // Geometry receipt: Kevin is an ACTUAL different actor (read-only Aisha parse).
  const aishaGlb = path.join(SEALED_CAMPAIGN, '71-quest3-max-reference', 'face-quality', 'aisha-coverage-cards.glb');
  if (fs.existsSync(aishaGlb)) {
    const abuf = fs.readFileSync(aishaGlb);
    const adv = new DataView(abuf.buffer, abuf.byteOffset, abuf.byteLength);
    const ajLen = adv.getUint32(12, true);
    const aj = JSON.parse(abuf.subarray(20, 20 + ajLen).toString('utf8'));
    const amat = aj.materials.map((m) => m.name);
    const kSkin = matNames.find((n) => /mpfb_skin/.test(n));
    const aSkin = amat.find((n) => /mpfb_skin/.test(n));
    check('distinct-skin', !!kSkin && !!aSkin && kSkin !== aSkin, `${kSkin} vs ${aSkin}`);
    check('distinct-materials', matNames.some((n) => !amat.includes(n)), 'kevin carries non-aisha materials');
    check('distinct-aisha-markers', amat.some((n) => /AuburnHair|blunt_bob/i.test(n)) && !matNames.some((n) => /blunt_bob/i.test(n)), 'hair mechanisms differ');
  } else {
    skip('distinct-aisha', 'sealed aisha-coverage-cards.glb absent');
  }
}

// 4. Synthetic matched fixture: same slots, D source swapped, nothing else moves.
function buildSyntheticActor(name, matName, geoShift, segs = 1) {
  const root = new THREE.Group(); root.name = name;
  const hip = new THREE.Bone(); hip.name = 'hip_' + name;
  const spine = new THREE.Bone(); spine.name = 'spine_' + name;
  spine.position.set(0, 0.5, 0); hip.add(spine); root.add(hip);
  hip.position.set(0, 1, 0);
  const geo = new THREE.BoxGeometry(0.4 + geoShift, 1.0, 0.25, segs, segs, segs);
  geo.translate(0, 0.5, 0);
  const count = geo.getAttribute('position').count;
  const si = new Uint16Array(count * 4), sw = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) { si[i * 4] = 0; si[i * 4 + 1] = 1; sw[i * 4] = 0.5; sw[i * 4 + 1] = 0.5; }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshStandardMaterial({ name: matName }));
  mesh.castShadow = true; mesh.receiveShadow = true;
  root.add(mesh);
  mesh.bind(new THREE.Skeleton([hip, spine]), mesh.matrixWorld);
  return root;
}
const mkTrack = () => new THREE.VectorKeyframeTrack('spine.position', [0, 1, 2], [0, 0.5, 0, 0, 0.6, 0, 0, 0.7, 0]);
const scene = new THREE.Scene();
const srcRoot = buildSyntheticActor('Aisha', 'aisha_skin_test', 0);
scene.add(srcRoot);
const clip = new THREE.AnimationClip('standing_idle_conversation', 2, [mkTrack()]);
const kevinTemplate = buildSyntheticActor('Kevin', 'kevin_scrub_test', 0.06, 2);
const kevinClip = new THREE.AnimationClip('ClinicalIdleConversation', 3.75, [mkTrack()]);

const stockFn = MATCHED.makeMatchedActorClone({ THREE, SkeletonUtils, mode: 'stock' });
const hStock = stockFn({ scene, sourceActor: srcRoot, clip });
check('stock-arm-shape', hStock.receipt.actorCount === 4 && hStock.receipt.mode === 'stock' && hStock.receipt.clones.length === 3, hStock.receipt.clones.map((c) => c.name).join(','));
const stockDPos = hStock.receipt.clones[2].position.slice();
hStock.dispose();
check('stock-dispose', scene.getObjectByName('Aisha-D') === undefined && scene.getObjectByName('Aisha') === srcRoot);

const kevinFn = MATCHED.makeMatchedActorClone({ THREE, SkeletonUtils, kevinTemplate, kevinClip, mode: 'kevin' });
const handle = kevinFn({ scene, sourceActor: srcRoot, clip });
check('kevin-arm-count', handle.receipt.actorCount === 4 && handle.receipt.mode === 'kevin' && handle.receipt.edge === 'both', `mode=${handle.receipt.mode} edge=${handle.receipt.edge}`);
check('kevin-receipt-distinct', handle.receipt.distinctActor !== null && handle.receipt.clones[2].source === 'kevin-template' && handle.receipt.clones[0].source === 'aisha-clone', JSON.stringify(handle.receipt.clones.map((c) => c.source)));
const roots = [];
scene.traverse((o) => { if (o && typeof o.name === 'string' && /^(Aisha(-[BC])?|Kevin)$/.test(o.name)) roots.push(o); });
check('witness-4-roots', roots.length === 4, roots.map((o) => o.name).join(','));
const noAishaD = scene.getObjectByName('Aisha-D') === undefined;
check('no-stock-d', noAishaD, 'D slot is Kevin, not a 4th Aisha clone');
const kevinDPos = handle.receipt.clones[2].position.slice();
const dDrift = Math.hypot(kevinDPos[0] - stockDPos[0], kevinDPos[1] - stockDPos[1], kevinDPos[2] - stockDPos[2]);
check('d-transform-identical', dDrift < 1e-9, 'drift=' + dDrift.toExponential(1));
const pos = roots.map((o) => o.getWorldPosition(new THREE.Vector3()));
let minGap = Infinity;
for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) minGap = Math.min(minGap, pos[i].distanceTo(pos[j]));
check('witness-distinct-transforms', roots.length === 4 && minGap >= 0.8, 'minGap=' + minGap.toFixed(3) + 'm');
let casterActors = 0, casterMeshes = 0;
for (const r of roots) {
  let n = 0;
  r.traverse((o) => { if (o && o.isSkinnedMesh === true && o.castShadow === true && o.receiveShadow === true) n++; });
  if (n > 0) casterActors++;
  casterMeshes += n;
}
check('shadow-casters-4-actors', casterActors === 4 && casterMeshes >= 4, `actors=${casterActors} meshes=${casterMeshes}`);
// Geometry receipt: Kevin root is materially/geometrically distinct.
const kevinRoot = scene.getObjectByName('Kevin');
let kevinMesh = null, aishaMesh = null;
kevinRoot.traverse((o) => { if (o && o.isSkinnedMesh === true && !kevinMesh) kevinMesh = o; });
srcRoot.traverse((o) => { if (o && o.isSkinnedMesh === true && !aishaMesh) aishaMesh = o; });
check('geometry-distinct', kevinMesh.material.name !== aishaMesh.material.name && kevinMesh.geometry.getAttribute('position').count !== aishaMesh.geometry.getAttribute('position').count, `${kevinMesh.material.name} vs ${aishaMesh.material.name}`);
const skels = new Set(); let shared = 0;
for (const r of roots) r.traverse((o) => { if (o && o.isSkinnedMesh === true) { if (skels.has(o.skeleton)) shared++; skels.add(o.skeleton); } });
check('skeleton-independence-4', shared === 0 && skels.size === 4, `sets=${skels.size} shared=${shared}`);
check('template-pristine', kevinTemplate.parent === null, 'preload template never added to scene');
const t0 = performance.now();
for (let i = 0; i < 120; i++) handle.update(1 / 60);
const msPerStep = (performance.now() - t0) / 120;
check('update-bounded', Number.isFinite(msPerStep) && msPerStep < 50, msPerStep.toFixed(3) + 'ms/step synthetic');
let threw = 0;
try { MATCHED.makeMatchedActorClone({ THREE, SkeletonUtils, mode: 'kevin' })({ scene, sourceActor: srcRoot, clip }); } catch { threw++; }
try { MATCHED.makeMatchedActorClone({ THREE, SkeletonUtils, mode: 'stock', kevinTemplate, kevinClip })({ scene, sourceActor: srcRoot, clip }); } catch { threw++; }
try { MATCHED.makeMatchedActorClone({ THREE, SkeletonUtils, kevinTemplate: new THREE.Group(), kevinClip, mode: 'kevin' })({ scene, sourceActor: srcRoot, clip }); } catch { threw++; }
check('fail-closed', threw === 3, 'threw=' + threw);
check('dispose-kevin-keeps-source', handle.dispose() === true && scene.getObjectByName('Kevin') === undefined && scene.getObjectByName('Aisha') === srcRoot && kevinTemplate.parent === null);

// 5. Overlay applier on a synthetic anchored snippet (real applier, per-job TMPDIR).
const JOB_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'matched-ab-'));
try {
  const snippet = [
    `import * as THREE from 'three';`,
    `import { makeFourActorClone } from '/four-actor-clone-hook.mjs';`,
    `const WIDTH = 1, HEIGHT = 1, ACTOR_ROUTE = '/aisha-coverage-cards.glb';`,
    `let scene = null;`,
    `async function main() {`,
    `  await prepareAishaAssets(ACTOR_ROUTE);`,
    `  const fourActor = makeFourActorClone({ THREE, SkeletonUtils });`,
    `  scene = createScene(canvas, { width: WIDTH, height: HEIGHT, antialias: true, allowWorkload: true, cloneActor: (o) => fourActor(o) });`,
    `  scene.applyDetailProfile('high');`,
    `  scene.applySourceAA(4);`,
    `  const shadow = scene.configureShadows(2048, 2, false);`,
    `  const receipt = { fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 } };`,
    `  return { scene, fourActor, receipt, shadow };`,
    `}`,
  ].join('\n');
  fs.writeFileSync(path.join(JOB_TMP, 'ward.mjs.4'), snippet);
  const run = (args) => spawnSync('node', [path.join(HERE, 'apply-matched-overlay.mjs'), ...args], { encoding: 'utf8' });
  let r = run(['--check', '--in', path.join(JOB_TMP, 'ward.mjs.4')]);
  check('overlay-check', r.status === 0, (r.stdout || '').trim().slice(0, 120));
  r = run(['--mode', 'stock', '--in', path.join(JOB_TMP, 'ward.mjs.4'), '--out', path.join(JOB_TMP, 'ward.stock.mjs')]);
  check('overlay-stock', r.status === 0);
  r = run(['--mode', 'kevin', '--in', path.join(JOB_TMP, 'ward.mjs.4'), '--out', path.join(JOB_TMP, 'ward.kevin.mjs')]);
  check('overlay-kevin', r.status === 0);
  const stock = fs.readFileSync(path.join(JOB_TMP, 'ward.kevin.mjs'), 'utf8');
  const stockTxt = fs.readFileSync(path.join(JOB_TMP, 'ward.stock.mjs'), 'utf8');
  check('overlay-kevin-flags', (stock.match(/MATCHED-KEVIN-V1/g) || []).length === 3);
  check('overlay-stock-clean', !/MATCHED-KEVIN-V1|kevinStore|kevin-full/.test(stockTxt));
  check('overlay-kevin-seam', stock.includes("await preloadKevin({ GLTFLoader, url: '/kevin-full.glb' })") && stock.includes("mode: 'kevin'"));
  fs.copyFileSync(path.join(JOB_TMP, 'ward.kevin.mjs'), path.join(JOB_TMP, 'ward.kevin.check.mjs'));
  fs.copyFileSync(path.join(JOB_TMP, 'ward.stock.mjs'), path.join(JOB_TMP, 'ward.stock.check.mjs'));
  const c1 = spawnSync('node', ['--check', path.join(JOB_TMP, 'ward.kevin.check.mjs')], { encoding: 'utf8' });
  const c2 = spawnSync('node', ['--check', path.join(JOB_TMP, 'ward.stock.check.mjs')], { encoding: 'utf8' });
  check('overlay-compile', c1.status === 0 && c2.status === 0);
} finally {
  fs.rmSync(JOB_TMP, { recursive: true, force: true });
}

const summary = {
  scope: 'matched-actor-ab-cpu',
  valid: failures === 0,
  failures,
  skipped,
  threeFrom,
  kevin: { name: KEVIN_PIN.name, sha256: KEVIN_PIN.sha256, bytes: KEVIN_PIN.bytes },
  arms: {
    a: 'stock 4x Aisha (B/C/D clones, ?edge=both)',
    b: 'matched 3x Aisha + Kevin in slot D at the same D transform (?edge=both)',
  },
  distinctRoots: 4,
  minGapMetres: Number(minGap.toFixed(4)),
  dSlotDrift: dDrift,
  coordinatorAB: 'PRIVATE lane: materialize kevin-full.glb from pin into private Ward copy, add routes, serve with ?edge=both on both arms; A: sealed 4x vs B: 3x + Kevin in D. Compare actorCount witness + distinct geometry/material census + shadow casters + fresh stereo rate. No realism claim.',
  noClaim: 'no realism/Quest-readiness claim; evidence-only license; headed run is coordinator-owned',
};
console.log(JSON.stringify(summary));
const args = process.argv.slice(2);
const ji = args.indexOf('--json');
if (ji !== -1 && args[ji + 1]) fs.writeFileSync(args[ji + 1], JSON.stringify(summary, null, 2) + '\n');
console.log(failures === 0 ? 'RESULT PASS' : 'RESULT FAIL(' + failures + ')');
process.exit(failures === 0 ? 0 : 1);
