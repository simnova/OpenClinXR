// apply-overlay.mjs — fail-closed coordinator applier for the four-actor
// private overlays. Applies exact-anchor string replacements (no fuzz):
// each anchor must occur EXACTLY once or the run aborts with no writes.
// Usage:
//   node apply-overlay.mjs --check                 # verify anchors only
//   node apply-overlay.mjs --apply --ward FILE --quest FILE
// Never run against sealed checkouts directly: copy ward.mjs /
// quest-direct.mjs into a private overlay dir first; this script refuses to
// write outside the --apply target paths given.
import fs from 'node:fs';

const WARD_ANCHORS = [
  {
    id: 'ward-imports',
    old: `import { demoPose } from '/aisha-protocol.mjs';
import { rewriteDarkDirectional, installDarkDirectional } from '/aa-dark-directional.mjs';`,
    add: `import { demoPose } from '/aisha-protocol.mjs';
import { rewriteDarkDirectional, installDarkDirectional } from '/aa-dark-directional.mjs';
// FOUR-ACTOR OVERLAY (private, Mac flat path only): drop-in clone hook lives
// in the worker lane dir and is served alongside this page by the coordinator
// (never committed to the sealed lane). SkeletonUtils resolves via the
// ward-server /three-addons/ passthrough (pinned three@0.185.0).
import { makeFourActorClone } from '/four-actor-clone-hook.mjs';
import * as SkeletonUtils from '/three-addons/utils/SkeletonUtils.js';`,
  },
  {
    id: 'ward-createScene',
    old: `  scene = createScene(canvas, { width: WIDTH, height: HEIGHT, antialias: true, allowWorkload: true });`,
    add: `  //    Four-actor overlay: single cloneActor call adds B/C/D with independent
  //    skeletons + mixers + live shadow parity (see hook receipt). Remove this
  //    hunk for the 1-actor control arm on the same fixture.
  const fourActor = makeFourActorClone({ THREE, SkeletonUtils });
  scene = createScene(canvas, { width: WIDTH, height: HEIGHT, antialias: true, allowWorkload: true, cloneActor: (o) => fourActor(o) });`,
  },
  {
    id: 'ward-receipt',
    old: `    route: 'lane72b-ward-flat-sbs-v1',
    raster: RASTER_NAME,`,
    add: `    route: 'lane72b-ward-flat-sbs-v1',
    raster: RASTER_NAME,
    fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },`,
  },
];

const QUEST_ANCHORS = [
  {
    id: 'quest-gate',
    old: `if (![1, 2].includes(actorCount) || (actorCount === 2`,
    add: `// FOUR-ACTOR OVERLAY (private, Quest native path only): actors=4 is scoped to
// aa71 wall-style diags with fresh skinning, same as the actors=2 gate.
if (![1, 2, 4].includes(actorCount) || (actorCount === 2`,
  },
  {
    id: 'quest-gate-4',
    old: `  throw Error('Second actor is scoped to Lane 71 wall trials with fresh skinning');`,
    add: `  throw Error('Second actor is scoped to Lane 71 wall trials with fresh skinning');
if (actorCount === 4
    && (!/^aa71-wall-[a-z0-9-]+$/.test(q.get('diag') ?? '') || coverageCards !== 'source'
      || q.get('nativeBoneUpload') !== '1'))
  throw Error('Four actors are scoped to Lane 71 wall trials with fresh skinning');`,
  },
  {
    id: 'quest-clone',
    old: `    cloneActor = options => addSecondActor({ ...options, THREE, SkeletonUtils, offset: [-1.15, 0, 0] });
  }`,
    add: `    cloneActor = options => addSecondActor({ ...options, THREE, SkeletonUtils, offset: [-1.15, 0, 0] });
  }
  if (actorCount === 4) {
    // Drop-in hook from the worker lane (served alongside candidate/ by the
    // coordinator, never committed to the sealed lane). One cloneActor call
    // adds B/C/D; the chained handle keeps the sealed update/dispose shape.
    const { makeFourActorClone } = await import('/four-actor-clone-hook.mjs');
    const SkeletonUtils = await import('three/addons/utils/SkeletonUtils.js');
    const fourActor = makeFourActorClone({ THREE, SkeletonUtils });
    cloneActor = options => fourActor(options);
  }`,
  },
];

function countOccurrences(haystack, needle) {
  let n = 0, i = 0;
  for (;;) {
    const j = haystack.indexOf(needle, i);
    if (j === -1) return n;
    n++;
    i = j + needle.length;
  }
}

function applySet(text, anchors, label) {
  for (const a of anchors) {
    const n = countOccurrences(text, a.old);
    if (n !== 1) throw new Error(`${label}/${a.id}: anchor occurs ${n}x (want exactly 1)`);
    text = text.replace(a.old, a.add);
  }
  return text;
}

const args = process.argv.slice(2);
const mode = args.includes('--check') ? 'check' : args.includes('--apply') ? 'apply' : null;
if (!mode) {
  console.error('usage: node apply-overlay.mjs --check | --apply --ward FILE --quest FILE');
  process.exit(2);
}
const wardIdx = args.indexOf('--ward'), questIdx = args.indexOf('--quest');

if (mode === 'check') {
  // Anchor-count audit against read-only sealed sources via env overrides.
  const wardFile = process.env.FOUR_ACTOR_WARD_SEALED ?? null;
  const questFile = process.env.FOUR_ACTOR_QUEST_SEALED ?? null;
  const out = {};
  if (wardFile) {
    const t = fs.readFileSync(wardFile, 'utf8');
    out.ward = Object.fromEntries(WARD_ANCHORS.map((a) => [a.id, countOccurrences(t, a.old)]));
  }
  if (questFile) {
    const t = fs.readFileSync(questFile, 'utf8');
    out.quest = Object.fromEntries(QUEST_ANCHORS.map((a) => [a.id, countOccurrences(t, a.old)]));
  }
  console.log(JSON.stringify({ scope: 'four-actor-apply-check', ...out }));
  const bad = [...Object.values(out.ward ?? {}), ...Object.values(out.quest ?? {})].some((n) => n !== 1);
  process.exit(!wardFile && !questFile ? 2 : bad ? 1 : 0);
}

// --apply: write only the two explicit target paths.
if (wardIdx === -1 || questIdx === -1 || !args[wardIdx + 1] || !args[questIdx + 1]) {
  console.error('apply needs --ward FILE --quest FILE (private overlay copies)');
  process.exit(2);
}
const wardPath = args[wardIdx + 1], questPath = args[questIdx + 1];
let wt = fs.readFileSync(wardPath, 'utf8');
wt = applySet(wt, WARD_ANCHORS, 'ward');
let qt = fs.readFileSync(questPath, 'utf8');
qt = applySet(qt, QUEST_ANCHORS, 'quest');
fs.writeFileSync(wardPath, wt);
fs.writeFileSync(questPath, qt);
console.log(JSON.stringify({ scope: 'four-actor-apply', ward: wardPath, quest: questPath, anchors: WARD_ANCHORS.length + QUEST_ANCHORS.length }));
