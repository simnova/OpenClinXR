// apply-matched-overlay.mjs — matched A/B ward-page applier (arm B only).
// Scope: four-actor-realism/source-profile/realism-actor-tier only. Patches
// PRIVATE ward page copies (per-job TMPDIR or staged MAC lane copies).
// Sealed trees and stock live files are read-only inputs; never patched.
// Arm A (baseline) is the stock four-actor page (ward.mjs.4) byte-identical.
// Arm B (kevin) swaps ONLY the clone-D source + clip: Kevin preloads once
// via the pinned GLTFLoader passthrough ahead of the hook; B/C clones, D
// transform, ?edge handling, shadows, detail, raster and timing are pinned.
//
// Anchors target ward.mjs.4 (post-four-actor overlay); each must occur
// EXACTLY once or the run aborts with no writes. Settings asserted
// byte-preserved: antialias:true, high profile, applySourceAA(4),
// configureShadows(2048,2,false), cloneActor hook line, fourActor receipt.
//
// Usage:
//   node apply-matched-overlay.mjs --check --in ward.mjs.4
//   node apply-matched-overlay.mjs --mode stock|kevin --in ward.mjs.4 --out ward.mjs.out
import fs from 'node:fs';

const A_IMPORT = `import { makeFourActorClone } from '/four-actor-clone-hook.mjs';`;
const A_HOOK = `  const fourActor = makeFourActorClone({ THREE, SkeletonUtils });`;
const A_PRELOAD_ANCHOR = `  await prepareAishaAssets(ACTOR_ROUTE);`;

const KEVIN_IMPORT_ADD = `import { makeFourActorClone } from '/four-actor-clone-hook.mjs';
import { preloadKevin, makeMatchedActorClone } from '/pinned-matched-runtime.mjs';
import { GLTFLoader } from '/three-addons/loaders/GLTFLoader.js'; // MATCHED-KEVIN-V1 (pinned passthrough; stock arm omits this line)`;

const KEVIN_PRELOAD_ADD = `  await prepareAishaAssets(ACTOR_ROUTE);
  const kevinStore = await preloadKevin({ GLTFLoader, url: '/kevin-full.glb' }); // MATCHED-KEVIN-V1 (one setup await ahead of the hook; zero timed-draw work)`;

const KEVIN_HOOK_ADD = `  const fourActor = makeMatchedActorClone({ THREE, SkeletonUtils, kevinTemplate: kevinStore.kevinRoot, kevinClip: kevinStore.kevinClip, mode: 'kevin' }); // MATCHED-KEVIN-V1 (B/C clones + Kevin in slot D at the same D transform)`;

// Settings that must survive byte-identical (kevin arm changes the hook
// source only; stock arm changes nothing).
const PRESERVED_ONCE = [
  'antialias: true,',
  "scene.applyDetailProfile('high');",
  'scene.applySourceAA(4);',
  'configureShadows(2048, 2, false)',
  'cloneActor: (o) => fourActor(o)',
  'fourActor: scene.actorStudy',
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
  if (mode !== 'stock' && mode !== 'kevin') throw new Error(`mode must be stock|kevin (got ${mode})`);
  for (const [id, needle] of [['hook-import', A_IMPORT], ['hook-line', A_HOOK], ['preload-anchor', A_PRELOAD_ANCHOR]]) {
    const n = countOccurrences(text, needle);
    if (n !== 1) throw new Error(`matched/${id} anchor drift: occurs ${n}x (want exactly 1)`);
  }
  if (mode === 'kevin') {
    text = text.replace(A_IMPORT, KEVIN_IMPORT_ADD);
    text = text.replace(A_PRELOAD_ANCHOR, KEVIN_PRELOAD_ADD);
    text = text.replace(A_HOOK, KEVIN_HOOK_ADD);
  }
  const wantFlags = mode === 'kevin' ? 3 : 0;
  const flags = countOccurrences(text, 'MATCHED-KEVIN-V1');
  if (flags !== wantFlags) throw new Error(`matched flag count drift: ${flags}x (want ${wantFlags} for ${mode})`);
  for (const p of PRESERVED_ONCE) {
    const c = countOccurrences(text, p);
    if (c < 1) throw new Error(`matched preserved-setting drift ${JSON.stringify(p.slice(0, 42))}: occurs ${c}x (want >= 1)`);
  }
  if (mode === 'stock') {
    for (const bad of ['makeMatchedActorClone', 'preloadKevin', 'kevin-full.glb', 'kevinStore']) {
      if (text.includes(bad)) throw new Error(`matched stock contaminated: contains ${bad}`);
    }
  } else {
    for (const good of ['makeMatchedActorClone', 'preloadKevin', '/kevin-full.glb', 'kevinStore']) {
      if (!text.includes(good)) throw new Error(`matched kevin seam missing: ${good}`);
    }
    if (text.includes('makeFourActorClone({ THREE, SkeletonUtils })')) {
      throw new Error('matched kevin arm still carries the stock hook line');
    }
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
    const counts = {
      'hook-import': countOccurrences(t, A_IMPORT),
      'hook-line': countOccurrences(t, A_HOOK),
      'preload-anchor': countOccurrences(t, A_PRELOAD_ANCHOR),
    };
    for (const p of PRESERVED_ONCE) counts['preserved:' + p.slice(0, 28)] = countOccurrences(t, p);
    console.log(JSON.stringify({ scope: 'matched-overlay-check', in: f, counts }));
    const bad = counts['hook-import'] !== 1 || counts['hook-line'] !== 1 || counts['preload-anchor'] !== 1
      || PRESERVED_ONCE.some((p) => countOccurrences(t, p) < 1);
    process.exit(bad ? 1 : 0);
  }
  const mode = get('--mode');
  const fin = get('--in');
  const fout = get('--out');
  if (!mode || !fin || !fout) throw new Error('usage: --mode stock|kevin --in FILE --out FILE');
  if (fin === fout) throw new Error('refusing to patch in place (private copy only)');
  const src = fs.readFileSync(fin, 'utf8');
  fs.writeFileSync(fout, applyMode(src, mode));
  console.log(JSON.stringify({ scope: 'matched-overlay-apply', mode, in: fin, out: fout }));
} catch (e) {
  console.error(`apply-matched-overlay: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
