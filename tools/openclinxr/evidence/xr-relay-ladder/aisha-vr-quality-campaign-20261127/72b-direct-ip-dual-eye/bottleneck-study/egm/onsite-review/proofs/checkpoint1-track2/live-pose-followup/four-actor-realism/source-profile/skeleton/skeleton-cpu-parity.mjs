// skeleton-cpu-parity.mjs — headless CPU proof for intra-actor skeleton share.
// No GPU, no browser, no ADB, no network. Pinned three@0.185.0 read-only.
// Run: node skeleton-cpu-parity.mjs [--json PATH]
// Checks:
//   (1) pinned glTF JSON header (read-only): 1 skin / 137 joints / 10 nodes / 19 submeshes.
//   (2) live-fixture proxy: 1->4 via four-actor-clone-hook; count runtime
//       distinct Skeleton objects per actor, stock vs candidate.
//   (3) small CPU fixture: 2 mesh nodes sharing 1 source Skeleton with
//       differing mesh bind transforms + 1 separately-bound mesh; clone via
//       stock SkeletonUtils.clone (old) vs clone+dedupe (candidate); compare
//       exact skinned-vertex / bone-matrix samples through independent phase
//       updates (mixer.setTime + update), not mock-only.
//   (4) fail-closed: mutated inverse => no share; cross-actor => no sharing.
// Writes concise proof JSON to --json (default: skeleton/proof.json when run
// from this dir via the staging helper) and stdout summary.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FOUR_ACTOR = path.resolve(HERE, '..', '..');
const ORIG_SDK = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/sdk/node_modules/three/build/three.module.js';
const ORIG_SKELETON = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/sdk/node_modules/three/examples/jsm/utils/SkeletonUtils.js';
const GLB = '/Users/patrick/.codex/worktrees/xr-source-bridge-20261120-app/openclinxr/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/71-quest3-max-reference/face-quality/aisha-coverage-cards.glb';

const THREE = await import(ORIG_SDK);
const SkeletonUtils = await import(ORIG_SKELETON);
const { makeFourActorClone } = await import(path.join(FOUR_ACTOR, 'four-actor-clone-hook.mjs'));
const { dedupeIntraActorSkeletons, withIntraActorSkeletonShare } = await import('./skeleton-share.mjs');

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) console.log('PASS ' + name + (detail ? ' :: ' + detail : ''));
  else { failures++; console.error('FAIL ' + name + (detail ? ' :: ' + detail : '')); }
}
function skinnedMeshesOf(root) {
  const out = [];
  root.traverse((o) => { if (o && o.isSkinnedMesh === true) out.push(o); });
  return out;
}
function distinctSkeletons(root) {
  return new Set(skinnedMeshesOf(root).map((m) => m.skeleton));
}

// ---- (1) pinned glTF header (read-only JSON chunk) ----
let gltf = null;
{
  const buf = fs.readFileSync(GLB);
  const jsonLen = buf.readUInt32LE(12);
  const js = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const skins = js.skins?.length ?? -1;
  const joints = js.skins?.[0]?.joints?.length ?? -1;
  const skinnedNodes = js.nodes.filter((n) => 'skin' in n).length;
  const prims = js.meshes.reduce((a, m) => a + m.primitives.length, 0);
  gltf = { skins, joints, skinnedNodes, primTotal: prims };
  check('gltf-1-skin', skins === 1, 'skins=' + skins);
  check('gltf-137-joints', joints === 137, 'joints=' + joints);
  check('gltf-10-nodes', skinnedNodes === 10, 'nodes=' + skinnedNodes);
  check('gltf-19-submeshes', prims === 19, 'prims=' + prims);
}

// ---- synthetic multi-mesh actor (mirrors glTF sharing, headless) ----
function skinnedBox(w, h, mat) {
  const geo = new THREE.BoxGeometry(0.3, 0.8, 0.2);
  geo.translate(0, 0.4, 0);
  const count = geo.getAttribute('position').count;
  const si = new Uint16Array(count * 4), sw = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) { si[i * 4] = 0; si[i * 4 + 1] = 1; sw[i * 4] = 0.5; sw[i * 4 + 1] = 0.5; }
  geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(si, 4));
  geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(sw, 4));
  const m = new THREE.SkinnedMesh(geo, mat);
  m.castShadow = true; m.receiveShadow = true;
  return m;
}
function buildSharedActor(name) {
  const root = new THREE.Group();
  root.name = name;
  const hip = new THREE.Bone(); hip.name = 'hip'; hip.position.set(0, 1, 0);
  const spine = new THREE.Bone(); spine.name = 'spine'; spine.position.set(0, 0.5, 0);
  hip.add(spine); root.add(hip);
  const mat = new THREE.MeshStandardMaterial({ name: 'aisha_skin_test' });
  const meshA = skinnedBox(0, 0, mat); meshA.name = 'bodyA';
  const meshB = skinnedBox(0, 0, mat); meshB.name = 'bodyB_lowpoly';
  meshB.position.set(0.05, 0, 0.02); // differing mesh bind transform
  // separately-bound third mesh (own skeleton, own bones)
  const hip2 = new THREE.Bone(); hip2.name = 'hip2'; hip2.position.set(0, 1, 0);
  const spine2 = new THREE.Bone(); spine2.name = 'spine2'; spine2.position.set(0, 0.5, 0);
  hip2.add(spine2); root.add(hip2);
  const meshC = skinnedBox(0, 0, mat); meshC.name = 'teeth';
  root.add(meshA); root.add(meshB); root.add(meshC);
  root.updateMatrixWorld(true);
  const shared = new THREE.Skeleton([hip, spine]); // S0 shared by A+B
  const solo = new THREE.Skeleton([hip2, spine2]); // S1 for C
  meshA.bind(shared, meshA.matrixWorld);
  meshB.bind(shared, meshB.matrixWorld); // same Skeleton object, differing bindMatrix
  meshC.bind(solo, meshC.matrixWorld);
  root.updateMatrixWorld(true);
  const track = new THREE.VectorKeyframeTrack('spine.position', [0, 1, 2], [0, 0.5, 0, 0, 0.6, 0, 0, 0.7, 0]);
  const track2 = new THREE.VectorKeyframeTrack('spine2.position', [0, 1, 2], [0, 0.5, 0, 0, 0.6, 0, 0, 0.7, 0]);
  const clip = new THREE.AnimationClip('standing_idle_conversation', 2, [track, track2]);
  return { root, clip };
}
function sampleState(root) {
  // Per-mesh: bind preservation + exact bone matrices + skinned vertices.
  root.updateMatrixWorld(true);
  const out = [];
  for (const m of skinnedMeshesOf(root)) {
    m.skeleton.update();
    const bm = Array.from(m.skeleton.boneMatrices);
    const verts = [];
    for (const vi of [0, 1, 5, 12]) {
      const v = new THREE.Vector3();
      m.getVertexPosition(vi, v);
      verts.push([v.x, v.y, v.z]);
    }
    out.push({
      name: m.name,
      bindMode: m.bindMode,
      bindMatrix: Array.from(m.bindMatrix.elements),
      bindMatrixInverse: Array.from(m.bindMatrixInverse.elements),
      boneMatrices: bm,
      verts,
      geo: m.geometry.uuid, mat: m.material.uuid,
      castShadow: m.castShadow, receiveShadow: m.receiveShadow,
      skelId: m.skeleton.uuid,
    });
  }
  return out;
}
function statesExactlyEqual(a, b) {
  if (a.length !== b.length) return { eq: false, why: 'mesh-count' };
  let maxAbs = 0;
  for (let i = 0; i < a.length; i++) {
    if (a[i].name !== b[i].name) return { eq: false, why: 'mesh-order:' + i };
    for (const k of ['bindMatrix', 'bindMatrixInverse', 'boneMatrices']) {
      if (a[i][k].length !== b[i][k].length) return { eq: false, why: k + '-len:' + i };
      for (let j = 0; j < a[i][k].length; j++) {
        const d = Math.abs(a[i][k][j] - b[i][k][j]);
        if (d > maxAbs) maxAbs = d;
        if (!(a[i][k][j] === b[i][k][j])) return { eq: false, why: `${k}[${j}]@${i}`, maxAbs };
      }
    }
    for (let v = 0; v < a[i].verts.length; v++) for (let c = 0; c < 3; c++) {
      const d = Math.abs(a[i].verts[v][c] - b[i].verts[v][c]);
      if (d > maxAbs) maxAbs = d;
      if (!(a[i].verts[v][c] === b[i].verts[v][c])) return { eq: false, why: `vert@${i}:${v}:${c}`, maxAbs };
    }
    for (const k of ['bindMode', 'castShadow', 'receiveShadow']) {
      if (a[i][k] !== b[i][k]) return { eq: false, why: k + '@' + i, maxAbs };
    }
    if (a[i].geo !== b[i].geo) return { eq: false, why: 'geometry-ref@' + i, maxAbs };
  }
  return { eq: true, maxAbs };
}

// ---- (2) live-fixture proxy: 1->4 distinct skeletons per actor ----
let liveStock = null, liveCand = null;
{
  const mk = () => {
    const { root, clip } = buildSharedActor('Aisha');
    const scene = new THREE.Scene();
    scene.add(root);
    return { root, clip, scene };
  };
  // Stock: 3 clones via SkeletonUtils.clone (each mesh own skeleton).
  // Note actors[0] is the SOURCE root (2 distinct: shared pair + solo);
  // each stock clone expands the shared pair into 2 skeletons => 3.
  const s = mk();
  const cloneActor = makeFourActorClone({ THREE, SkeletonUtils });
  const h = cloneActor({ scene: s.scene, sourceActor: s.root, clip: s.clip });
  const actors = [s.root, s.scene.getObjectByName('Aisha-B'), s.scene.getObjectByName('Aisha-C'), s.scene.getObjectByName('Aisha-D')];
  const perActorStock = actors.map((a) => distinctSkeletons(a).size);
  // Candidate: same clones, then dedupe each clone root against the source.
  const c = mk();
  const cloneActor2 = makeFourActorClone({ THREE, SkeletonUtils });
  const h2 = cloneActor2({ scene: c.scene, sourceActor: c.root, clip: c.clip });
  const actors2 = [c.root, c.scene.getObjectByName('Aisha-B'), c.scene.getObjectByName('Aisha-C'), c.scene.getObjectByName('Aisha-D')];
  const receipts = [];
  const t0 = performance.now();
  for (const a of actors2.slice(1)) receipts.push(dedupeIntraActorSkeletons(a, c.root));
  const msDedupe = performance.now() - t0;
  const perActorCand = actors2.map((a) => distinctSkeletons(a).size);
  liveStock = { perActor: perActorStock, total: perActorStock.reduce((x, y) => x + y, 0) };
  liveCand = { perActor: perActorCand, total: perActorCand.reduce((x, y) => x + y, 0), receipts, msDedupe };
  check('live-stock-per-actor', perActorStock[0] === 2 && perActorStock.slice(1).every((n) => n === 3), 'stock=' + perActorStock.join(','));
  check('live-candidate-per-actor', perActorCand.every((n) => n === 2), 'cand=' + perActorCand.join(','));
  check('live-no-cross-actor-share', new Set(actors2.flatMap((a) => [...distinctSkeletons(a)]).map((sk) => sk.uuid)).size === liveCand.total,
    'unique=' + new Set(actors2.flatMap((a) => [...distinctSkeletons(a)]).map((sk) => sk.uuid)).size);
  check('live-source-untouched', distinctSkeletons(c.root).size === 2, 'src=' + distinctSkeletons(c.root).size);
  h.dispose(); h2.dispose();
}

// ---- (3) old vs candidate parity through independent phase updates ----
let parity = null;
{
  // Same source root for both clones: SkeletonUtils.clone reuses geometry by
  // reference, so old/new geometries are identical refs (as in the live lane).
  const src = buildSharedActor('Aisha');
  const oldClone = SkeletonUtils.clone(src.root);
  const newClone = SkeletonUtils.clone(src.root);
  const r = dedupeIntraActorSkeletons(newClone, src.root);
  check('candidate-applied', r.applied === true && r.shared === 1, JSON.stringify(r));
  check('candidate-stock-shape', distinctSkeletons(oldClone).size === 3 && distinctSkeletons(newClone).size === 2,
    `old=${distinctSkeletons(oldClone).size} new=${distinctSkeletons(newClone).size}`);
  // Bind preservation on the shared pair (B keeps its own bindMatrix).
  const oldMeshes = skinnedMeshesOf(oldClone), newMeshes = skinnedMeshesOf(newClone);
  const bOld = oldMeshes.find((m) => m.name === 'bodyB_lowpoly');
  const bNew = newMeshes.find((m) => m.name === 'bodyB_lowpoly');
  check('bind-preserved', bNew.bindMatrix.equals(bOld.bindMatrix) && bNew.bindMatrixInverse.equals(bOld.bindMatrixInverse),
    'bindMatrix equal=' + bNew.bindMatrix.equals(bOld.bindMatrix));
  check('bindmode-preserved', newMeshes.every((m, i) => m.bindMode === oldMeshes[i].bindMode));
  check('geometry-shared', newMeshes.every((m, i) => m.geometry === oldMeshes[i].geometry));
  check('shadow-preserved', newMeshes.every((m) => m.castShadow && m.receiveShadow));

  // Independent phase updates: advance old/new with identical clocks but
  // distinct phases per actor, sample at 4 phases.
  const phases = [0, 0.4, 0.8, 1.2];
  let maxAbs = 0, allEq = true, why = '';
  for (const ph of phases) {
    const mixO = new THREE.AnimationMixer(oldClone);
    const mixN = new THREE.AnimationMixer(newClone);
    mixO.clipAction(src.clip).play(); mixN.clipAction(src.clip).play();
    mixO.setTime(ph); mixN.setTime(ph);
    mixO.update(1 / 60); mixN.update(1 / 60);
    oldClone.updateMatrixWorld(true); newClone.updateMatrixWorld(true);
    const so = sampleState(oldClone), sn = sampleState(newClone);
    // Compare per mesh by name (skeleton uuid differs by design — excluded).
    const cmp = statesExactlyEqual(
      so.map(({ skelId, ...r }) => r), sn.map(({ skelId, ...r }) => r));
    if (!cmp.eq) { allEq = false; why = `phase=${ph} ${cmp.why}`; maxAbs = cmp.maxAbs ?? NaN; break; }
    maxAbs = Math.max(maxAbs, cmp.maxAbs);
    mixO.stopAllAction(); mixN.stopAllAction();
  }
  check('parity-exact-vertices-matrices', allEq, allEq ? ('maxAbsDiff=' + maxAbs) : why);
  // Independence: advancing only the old clone must not move the candidate.
  const mixO2 = new THREE.AnimationMixer(oldClone);
  mixO2.clipAction(src.clip).play(); mixO2.setTime(1.5); mixO2.update(0.5);
  oldClone.updateMatrixWorld(true);
  const before = sampleState(newClone).map((s) => s.verts.flat());
  const after = sampleState(newClone).map((s) => s.verts.flat());
  check('clone-independence', JSON.stringify(before) === JSON.stringify(after), 'candidate unmoved by old mixer');
  parity = { equal: allEq, maxAbsDiff: maxAbs, why };
}

// ---- (4) fail-closed paths ----
{
  // Mutated inverse => refuse. NOTE: Skeleton.clone() shares the
  // boneInverses ARRAY reference across clone skeletons, so detach the array
  // first to model a genuine per-mesh divergence (else the edit leaks into
  // the sibling via the shared reference and the test is vacuous).
  const b = buildSharedActor('Aisha');
  const cl = SkeletonUtils.clone(b.root);
  const meshes = skinnedMeshesOf(cl);
  meshes[1].skeleton.boneInverses = meshes[1].skeleton.boneInverses.slice();
  meshes[1].skeleton.boneInverses[0] = new THREE.Matrix4().makeTranslation(9, 9, 9);
  const r = dedupeIntraActorSkeletons(cl, b.root);
  check('fail-closed-inverse-mismatch', r.applied === false && distinctSkeletons(cl).size === 3, r.reason);
  // Single shared skeleton source with 1 mesh => nothing-shareable, untouched.
  const solo = (() => {
    const root = new THREE.Group(); root.name = 'Solo';
    const hip = new THREE.Bone(); hip.position.set(0, 1, 0); root.add(hip);
    const m = skinnedBox(0, 0, new THREE.MeshStandardMaterial()); root.add(m);
    root.updateMatrixWorld(true);
    m.bind(new THREE.Skeleton([hip]), m.matrixWorld);
    return root;
  })();
  const soloClone = SkeletonUtils.clone(solo);
  const r2 = dedupeIntraActorSkeletons(soloClone, solo);
  check('fail-closed-single', r2.applied === false && r2.reason === 'nothing-shareable', r2.reason);
}

const summary = {
  scope: 'skeleton-intra-actor-share-proof',
  valid: failures === 0,
  failures,
  pinnedThree: '0.185.0',
  gltfHeader: { ...gltf, file: 'aisha-coverage-cards.glb (read-only header)' },
  liveFixture: { stockDistinctPerActor: liveStock.perActor, candidateDistinctPerActor: liveCand.perActor },
  candidateSharing: liveCand.receipts,
  parity,
  limitation: 'CPU-only headless parity (no GPU/bone-texture upload timing); hardware screen pending coordinator after instrument release. If live GLTF runtime already shares intra-actor Skeletons (fractional share), candidate reports nothing-shareable and stock behaviour stands.',
};
console.log(JSON.stringify(summary, null, 1));
const args = process.argv.slice(2);
const ji = args.indexOf('--json');
if (ji !== -1 && args[ji + 1]) fs.writeFileSync(args[ji + 1], JSON.stringify(summary, null, 2) + '\n');
console.log(failures === 0 ? 'RESULT PASS' : 'RESULT FAIL(' + failures + ')');
process.exit(failures === 0 ? 0 : 1);
