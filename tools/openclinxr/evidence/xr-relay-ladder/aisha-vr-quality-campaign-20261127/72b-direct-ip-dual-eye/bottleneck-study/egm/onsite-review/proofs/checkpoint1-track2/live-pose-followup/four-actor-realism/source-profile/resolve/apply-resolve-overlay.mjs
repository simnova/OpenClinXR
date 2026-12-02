// apply-resolve-overlay.mjs — fail-closed RESOLVE-NOAA treatment applier.
// Scope: four-actor-realism/source-profile/resolve only. Patches PRIVATE
// overlay copies only (per-job TMPDIR or staged MAC lane copies). Sealed
// trees and stock live files are read-only inputs; never patched in place.
//
// Treatment (one functional change only):
//   createScene(canvas, { ..., antialias: true, ... })
//   -> createScene(canvas, { ..., antialias: false, // RESOLVE-NOAA ... })
// Offscreen 4x is untouched: applySourceAA(4) + sourceAAReceipt guard +
// A2C bound pass + shadows/detail/workload/raster/bitrate/pose all preserved.
// The sealed `if (sourceAA.actualSamples !== 4) fail(...)` guard stays armed:
// if default-noAA ever broke the offscreen 4x bind, setup fails loudly.
//
// Witness (read-only, void perturbation — no draws, clears, readPixels,
// state changes, or per-frame work):
//   - __resolveDefaultAA: getContextAttributes().antialias (default canvas)
//   - __resolveDefaultSamples: getParameter(SAMPLES) with the null-bound
//     default framebuffer after the warmup resolve (no setRenderTarget call)
//   - offscreen requested/actual carried from the existing sourceAA receipt
// Both are frozen into the ready receipt as resolveNoAA. No per-frame cost:
// two getters run once in setup(), never in render().
//
// Usage:
//   node apply-resolve-overlay.mjs --in ward.mjs.4 --out ward.mjs.noaa
//   node apply-resolve-overlay.mjs --check --in ward.mjs.4   # anchors only
// Anchors must each occur EXACTLY once or the run aborts with no writes.
// Compose AFTER the four-actor overlay (anchor tolerates its cloneActor +
// fourActor lines); compose BEFORE or AFTER the instrument timing overlay
// (disjoint anchors: driver/mjs vs ward page).
import fs from 'node:fs';

const ANCHORS = [
  {
    id: 'resolve-createScene-antialias',
    old: 'antialias: true,',
    add: 'antialias: false, /* RESOLVE-NOAA-V1 (default-canvas MSAA off; offscreen applySourceAA(4) untouched) */',
  },
  {
    id: 'resolve-witness-vars',
    old: '  const sourceAA = scene.sourceAAReceipt();',
    add: `  const sourceAA = scene.sourceAAReceipt();
  // RESOLVE-NOAA-V1 witness (setup-only getters, void perturbation).
  const __resolveGl = (() => { try { return scene.renderer.getContext(); } catch (e) { return null; } })();
  const __resolveDefaultAA = (() => { try { const a = __resolveGl && __resolveGl.getContextAttributes ? __resolveGl.getContextAttributes() : null; return a ? (a.antialias === true) : null; } catch (e) { return null; } })();
  const __resolveDefaultSamples = (() => { try { return __resolveGl ? (__resolveGl.getParameter(__resolveGl.SAMPLES) | 0) : null; } catch (e) { return null; } })();`,
  },
  {
    id: 'resolve-receipt',
    old: `    route: 'lane72b-ward-flat-sbs-v1',
    raster: RASTER_NAME,`,
    add: `    route: 'lane72b-ward-flat-sbs-v1',
    raster: RASTER_NAME,
    resolveNoAA: Object.freeze({ treatment: 'resolve-noaa-v1', // RESOLVE-NOAA-V1 receipt witness
      canvasAntialias: false, defaultAntialias: (__resolveDefaultAA ?? null), defaultSamples: (__resolveDefaultSamples ?? null), offscreenRequested: sourceAA.requested, offscreenActual: sourceAA.actualSamples }),`,
  },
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

function applySet(text) {
  for (const a of ANCHORS) {
    const n = countOccurrences(text, a.old);
    if (n !== 1) throw new Error(`resolve anchor drift ${a.id}: occurs ${n}x (want exactly 1)`);
    text = text.replace(a.old, a.add);
  }
  // Guard: exactly one RESOLVE-NOAA flag site, no other antialias edits.
  const flagSites = countOccurrences(text, 'RESOLVE-NOAA-V1');
  if (flagSites !== 3) throw new Error(`resolve flag count drift: ${flagSites}x (want 3: createScene + witness + receipt)`);
  if (countOccurrences(text, 'antialias: true,') !== 0) throw new Error('resolve left a second antialias:true site');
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
    const counts = Object.fromEntries(ANCHORS.map((a) => [a.id, countOccurrences(t, a.old)]));
    console.log(JSON.stringify({ scope: 'resolve-noaa-check', in: f, counts }));
    const bad = Object.values(counts).some((n) => n !== 1);
    process.exit(bad ? 1 : 0);
  }
  const fin = get('--in');
  const fout = get('--out');
  if (!fin || !fout) throw new Error('usage: --in FILE --out FILE [--check]');
  const src = fs.readFileSync(fin, 'utf8');
  fs.writeFileSync(fout, applySet(src));
  console.log(JSON.stringify({ scope: 'resolve-noaa-apply', in: fin, out: fout, anchors: ANCHORS.length }));
} catch (e) {
  console.error(`apply-resolve-overlay: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
