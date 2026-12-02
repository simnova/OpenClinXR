// four-actor-cpu-probe.mjs — headless CPU proof: synthetic 1->4 fixture with
// motion + live-shadow flags. No GPU, no browser, no ADB, no network.
// Run: node four-actor-cpu-probe.mjs [--json PATH]
// Uses pinned three@0.185.0 from the sealed reference SDK (read-only).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ORIG_SDK = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/sdk/node_modules/three/build/three.module.js';
const ORIG_SKELETON = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/sdk/node_modules/three/examples/jsm/utils/SkeletonUtils.js';

const THREE = await import(ORIG_SDK);
const SkeletonUtils = await import(ORIG_SKELETON);
const { makeFourActorClone, FOUR_ACTOR_PROVENANCE } = await import('./four-actor-clone-hook.mjs');

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log('PASS ' + name + (detail ? ' :: ' + detail : ''));
  else { failures++; console.error('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}

function buildSyntheticActor() {
  const root = new THREE.Group();
  root.name = 'Aisha';
  const hip = new THREE.Bone(); hip.name = 'hip';
  const spine = new THREE.Bone(); spine.name = 'spine';
  spine.position.set(0, 0.5, 0); hip.add(spine); root.add(hip);
  hip.position.set(0, 1, 0);
  const geo = new THREE.BoxGeometry(0.4, 1.0, 0.25);
  geo.translate(0, 0.5, 0);
  const count = geo.getAttribute('position').count;
  const skinIndex = new Uint16Array(count * 4), skinWeight = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) { skinIndex[i * 4] = 0; skinIndex[i * 4 + 1] = 1; skinWeight[i * 4] = 0.5; skinWeight[i * 4 + 1] = 0.5; }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  const morphA = new Float32Array(geo.getAttribute('position').array);
  const morphE = new Float32Array(geo.getAttribute('position').array);
  for (let i = 0; i < morphA.length; i += 3) { morphA[i] += 0.01; morphE[i + 1] += 0.01; }
  geo.morphAttributes.position = [new THREE.Float32BufferAttribute(morphA, 3), new THREE.Float32BufferAttribute(morphE, 3)];
  const mat = new THREE.MeshStandardMaterial({ name: 'aisha_skin_test' });
  const mesh = new THREE.SkinnedMesh(geo, mat);
  mesh.name = 'aisha_body_test';
  mesh.morphTargetDictionary = { viseme_aa: 0, viseme_E: 1 };
  mesh.morphTargetInfluences = [0.7, 0.3];
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  root.add(mesh);
  const skeleton = new THREE.Skeleton([hip, spine]);
  mesh.bind(skeleton, mesh.matrixWorld);
  root.updateMatrixWorld(true);
  const track = new THREE.VectorKeyframeTrack('spine.position', [0, 1, 2], [0, 0.5, 0, 0, 0.6, 0, 0, 0.7, 0]);
  const clip = new THREE.AnimationClip('standing_idle_conversation', 2, [track]);
  return { root, mesh, clip };
}

const t0 = performance.now();
const scene = new THREE.Scene();
const { root, clip } = buildSyntheticActor();
scene.add(root);

const cloneActor = makeFourActorClone({ THREE, SkeletonUtils });
const handle = cloneActor({ scene, sourceActor: root, clip });
const r = handle.receipt;
check('provenance', r.fixture === FOUR_ACTOR_PROVENANCE.fixture, r.fixture);
check('actor-count-4', r.actorCount === 4 && r.count === 4 && r.clones.length === 3, 'clones=' + r.clones.length);
// Runtime witness: traverse scene for the 4 named roots with distinct positions.
const roots = [];
scene.traverse((o) => { if (o && typeof o.name === 'string' && /^Aisha(-[BCD])?$/.test(o.name)) roots.push(o); });
check('witness-4-roots', roots.length === 4, roots.map((o) => o.name).join(','));
const pos = roots.map((o) => o.getWorldPosition(new THREE.Vector3()));
let minGap = Infinity;
for (let i = 0; i < pos.length; i++) for (let j = i + 1; j < pos.length; j++) minGap = Math.min(minGap, pos[i].distanceTo(pos[j]));
check('witness-distinct-transforms', roots.length === 4 && minGap >= 0.8, 'minGap=' + minGap.toFixed(3) + 'm');
// Shadow casters: every actor contributes live casters (no baked/static claim).
let casterMeshes = 0, casterActors = 0;
for (const a of [root, ...r.clones.map((c) => scene.getObjectByName(c.name))]) {
  let n = 0;
  a.traverse((o) => { if (o && o.isSkinnedMesh === true && o.castShadow === true && o.receiveShadow === true) n++; });
  if (n > 0) casterActors++;
  casterMeshes += n;
}
check('shadow-casters-live-4-actors', casterActors === 4 && casterMeshes >= 4, `actors=${casterActors} meshes=${casterMeshes}`);
// Skeleton independence across all 4 actors.
const skels = new Set(), bones = new Set();
let shared = 0;
for (const a of [root, handle.root, scene.getObjectByName('Aisha-C'), scene.getObjectByName('Aisha-D')]) {
  const meshes = [];
  a.traverse((o) => { if (o && o.isSkinnedMesh === true) meshes.push(o); });
  for (const m of meshes) {
    if (skels.has(m.skeleton)) shared++;
    skels.add(m.skeleton);
    for (const b of m.skeleton.bones) { if (bones.has(b.uuid)) shared++; bones.add(b.uuid); }
  }
}
check('skeleton-independence', shared === 0 && skels.size === 4, `skels=${skels.size} shared=${shared}`);
// Motion: advance B/C/D mixers via the chained handle; all four world poses diverge.
const mixerA = new THREE.AnimationMixer(root);
mixerA.clipAction(clip).play();
mixerA.setTime(0);
mixerA.update(0.5);
handle.update(0.5);
root.updateMatrixWorld(true);
const ys = [root, handle.root, scene.getObjectByName('Aisha-C'), scene.getObjectByName('Aisha-D')]
  .map((a) => { const v = new THREE.Vector3(); a.getObjectByName('spine').getWorldPosition(v); return v.y; });
const spread = Math.max(...ys) - Math.min(...ys);
check('motion-divergent-4', spread > 1e-6, 'spineY=[' + ys.map((y) => y.toFixed(4)).join(',') + ']');
// 1->4 timing: single update step cost stays bounded on CPU (no perf claim, guard only).
const steps = 120;
const t1 = performance.now();
for (let i = 0; i < steps; i++) handle.update(1 / 60);
const msPerStep = (performance.now() - t1) / steps;
check('update-bounded', Number.isFinite(msPerStep) && msPerStep < 50, msPerStep.toFixed(3) + 'ms/step synthetic');
// Fail-closed: duplicate names / NaN offset / bad clip rejected, scene restored.
let threw = 0;
try { makeFourActorClone({ THREE, SkeletonUtils, names: ['Aisha-B', 'Aisha-B', 'Aisha-D'] })({ scene, sourceActor: root, clip }); } catch { threw++; }
try { makeFourActorClone({ THREE, SkeletonUtils, offsets: [[NaN, 0, 0], [1.15, 0, 0], [0, 0, -1.1]] })({ scene, sourceActor: root, clip }); } catch { threw++; }
try { cloneActor({ scene, sourceActor: new THREE.Group(), clip }); } catch { threw++; }
check('fail-closed', threw === 3, 'threw=' + threw);
// Dispose removes B/C/D, keeps source.
const geoRef = root.children.find((o) => o.isSkinnedMesh).geometry;
check('dispose', handle.dispose() === true
  && scene.getObjectByName('Aisha-B') === undefined
  && scene.getObjectByName('Aisha-C') === undefined
  && scene.getObjectByName('Aisha-D') === undefined
  && scene.getObjectByName('Aisha') === root, 'source kept');
check('dispose-no-shared-release', geoRef.getAttribute('position').count > 0);

const msTotal = performance.now() - t0;
const summary = {
  scope: 'four-actor-cpu-probe', valid: failures === 0, failures,
  actorCount: 4, minGapMetres: Number(minGap.toFixed(4)),
  casterActors, casterMeshes, spineSpread: Number(spread.toFixed(5)),
  msPerStep: Number(msPerStep.toFixed(3)), msTotal: Number(msTotal.toFixed(1)),
};
console.log(JSON.stringify(summary));
const args = process.argv.slice(2);
const ji = args.indexOf('--json');
if (ji !== -1 && args[ji + 1]) fs.writeFileSync(args[ji + 1], JSON.stringify(summary, null, 2) + '\n');
console.log(failures === 0 ? 'RESULT PASS' : 'RESULT FAIL(' + failures + ')');
process.exit(failures === 0 ? 0 : 1);
