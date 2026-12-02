// apply-skeleton-overlay.mjs — opt-in intra-actor skeleton-share treatment applier.
// Scope: four-actor-realism/source-profile/skeleton/harness only. Patches
// PRIVATE ward page copies only (per-job TMPDIR or staged MAC lane copies).
// Sealed trees and stock live files are read-only inputs; never patched.
// Default arm (baseline) is witness-only: stock four-actor cloning untouched,
// plus one setup-once Skeleton census frozen into the existing fourActor
// receipt. Treatment arm (share) adds the skeleton-share import + wrapper.
//
// Modes:
//   baseline: witness only (no skeleton-share import, no cloneFn wrap).
//   share:    witness + import '/skeleton-share.mjs' + wrap fourActor with
//             withIntraActorSkeletonShare (actual route file staged in by the
//             coordinator runner; stock arm omits the import/wrap lines).
//
// Witness (setup-only traversal, void perturbation — no draws, clears,
// readPixels, state changes, or per-frame work):
//   - perActorSkeletonCounts: distinct Skeleton OBJECTS (Set identity, not
//     mesh counts) under each Aisha/Aisha-B/C/D root via getObjectByName;
//     null per missing root (where feasible).
//   - totalUniqueSkeletons: union across found actor roots (lets the reader
//     spot cross-actor sharing: union < sum would be a leak).
// Both arms carry the SAME census code; only the `treatment` label differs,
// so baseline counts are directly comparable. The fourActor receipt (with
// skeletonShare[] on the share arm, skeletonWitness on both) already flows
// through the existing staged live witness (state.fourActor) into the
// batch receipt — no driver change, no hot-loop probes.
//
// Anchors target ward.mjs.4 (post-four-actor overlay); each must occur
// EXACTLY once or the run aborts with no writes. Shadow/pose/codec/AA/queue
// settings are asserted unchanged (antialias:true, 2048 stride-2 shadows,
// applySourceAA(4), cloneActor hook line all still exactly once).
//
// Usage:
//   node apply-skeleton-overlay.mjs --check --in ward.mjs.4
//   node apply-skeleton-overlay.mjs --mode baseline|share --in ward.mjs.4 --out ward.mjs.out
import fs from 'node:fs';

const WITNESS_OLD = `    fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },`;

function witnessAdd(mode) {
  const label = mode === 'share' ? 'skeleton-share-v1' : 'skeleton-stock-baseline-v1';
  return `    fourActor: (() => { // SKELETON-SHARE-V1 witness (setup-only Skeleton census, no draws or per-frame work)
      const __skelFa = scene.actorStudy ? scene.actorStudy() : { count: 1 };
      const __skelPer = {};
      const __skelSeen = new Set();
      try {
        for (const __skelN of ['Aisha', 'Aisha-B', 'Aisha-C', 'Aisha-D']) {
          let __skelR = null;
          try { __skelR = scene.threeScene.getObjectByName(__skelN); } catch (e) { __skelR = null; }
          if (!__skelR) { __skelPer[__skelN] = null; continue; }
          const __skelSet = new Set();
          __skelR.traverse((__skelO) => { if (__skelO && __skelO.isSkinnedMesh === true && __skelO.skeleton) __skelSet.add(__skelO.skeleton); });
          __skelPer[__skelN] = __skelSet.size;
          for (const __skelS of __skelSet) __skelSeen.add(__skelS);
        }
      } catch (e) {}
      return Object.freeze({ ...__skelFa, skeletonWitness: Object.freeze({ treatment: '${label}', perActorSkeletonCounts: Object.freeze({ ...__skelPer }), totalUniqueSkeletons: __skelSeen.size }) });
    })(),`;
}

const SHARE_ONLY = [
  {
    id: 'skel-import',
    old: `import * as SkeletonUtils from '/three-addons/utils/SkeletonUtils.js';`,
    add: `import * as SkeletonUtils from '/three-addons/utils/SkeletonUtils.js';
import { withIntraActorSkeletonShare } from '/skeleton-share.mjs'; // SKELETON-SHARE-V1 route (coordinator-staged private copy; stock arm omits this line)`,
  },
  {
    id: 'skel-wrap',
    old: `  const fourActor = makeFourActorClone({ THREE, SkeletonUtils });`,
    add: `  const fourActor = withIntraActorSkeletonShare(makeFourActorClone({ THREE, SkeletonUtils })); // SKELETON-SHARE-V1 (opt-in intra-actor dedupe; stock arm keeps the unwrapped line)`,
  },
];

// Settings that must survive byte-identical in count (one functional change
// only: the share import + wrapper; baseline changes nothing functional).
const PRESERVED_ONCE = [
  'antialias: true,',
  'configureShadows(2048, 2, false)',
  '  scene.applySourceAA(4);',
  'cloneActor: (o) => fourActor(o)',
  WITNESS_OLD,
];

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

function applyMode(text, mode) {
  if (mode !== 'baseline' && mode !== 'share') throw new Error(`mode must be baseline|share (got ${mode})`);
  const n = countOccurrences(text, WITNESS_OLD);
  if (n !== 1) throw new Error(`skel/witness anchor drift: occurs ${n}x (want exactly 1)`);
  text = text.replace(WITNESS_OLD, witnessAdd(mode));
  if (mode === 'share') {
    for (const a of SHARE_ONLY) {
      const m = countOccurrences(text, a.old);
      if (m !== 1) throw new Error(`skel/${a.id} anchor drift: occurs ${m}x (want exactly 1)`);
      text = text.replace(a.old, a.add);
    }
  }
  const wantFlags = mode === 'share' ? 3 : 1;
  const flags = countOccurrences(text, 'SKELETON-SHARE-V1');
  if (flags !== wantFlags) throw new Error(`skel flag count drift: ${flags}x (want ${wantFlags} for ${mode})`);
  for (const p of PRESERVED_ONCE.slice(0, 4)) {
    const c = countOccurrences(text, p);
    if (c !== 1) throw new Error(`skel preserved-setting drift ${JSON.stringify(p.slice(0, 40))}: occurs ${c}x (want exactly 1)`);
  }
  if (mode === 'baseline' && countOccurrences(text, 'withIntraActorSkeletonShare') !== 0) {
    throw new Error('skel baseline contaminated: wrapper present in baseline arm');
  }
  return text;
}

const args = process.argv.slice(2);
const get = (k) => {
  const i = args.indexOf(k);
  return i === -1 ? null : (args[i + 1] ?? null);
};

try {
  if (args.includes('--check')) {
    const f = get('--in');
    if (!f) throw new Error('usage: --check --in FILE');
    const t = fs.readFileSync(f, 'utf8');
    const counts = { witness: countOccurrences(t, WITNESS_OLD) };
    for (const a of SHARE_ONLY) counts[a.id] = countOccurrences(t, a.old);
    console.log(JSON.stringify({ scope: 'skeleton-overlay-check', in: f, counts }));
    const bad = Object.values(counts).some((x) => x !== 1);
    process.exit(bad ? 1 : 0);
  }
  const mode = get('--mode');
  const fin = get('--in');
  const fout = get('--out');
  if (!mode || !fin || !fout) throw new Error('usage: --mode baseline|share --in FILE --out FILE');
  if (fin === fout) throw new Error('refusing to patch in place (private copy only)');
  const src = fs.readFileSync(fin, 'utf8');
  fs.writeFileSync(fout, applyMode(src, mode));
  console.log(JSON.stringify({ scope: 'skeleton-overlay-apply', mode, in: fin, out: fout }));
} catch (e) {
  console.error(`apply-skeleton-overlay: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
