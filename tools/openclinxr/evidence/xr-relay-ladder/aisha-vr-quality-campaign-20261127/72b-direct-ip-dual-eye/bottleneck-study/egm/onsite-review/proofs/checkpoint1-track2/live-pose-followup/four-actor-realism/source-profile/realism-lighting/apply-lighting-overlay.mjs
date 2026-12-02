// apply-lighting-overlay.mjs — fail-closed REALISM-LIGHTING overlay (realism-lighting/ only).
// Ward-only single-factor change on PRIVATE staged copies (per-job TMPDIR or the
// coordinator's staged mac-lane copy): live 2048 stride-2 -> stride-1. The
// optional 4096 rung is bound and staged separately (one --size per
// invocation); only the shadow raster changes there (stride stays 1).
// Sealed scene bytes, materials, geometry, camera, output size untouched.
// No heuristic dim/flattening token is introduced (matteRoom refused).
//
//   node apply-lighting-overlay.mjs --shadow --in FILE --out FILE --size 2048|4096 --stride 1
//   node apply-lighting-overlay.mjs --shadow --check --in FILE --size 2048|4096 --stride 1
import fs from 'node:fs';

const SIZES = Object.freeze([2048, 4096]);
const SHADOW_OLD = '  const shadow = scene.configureShadows(2048, 2, false);';
const RECEIPT_OLD = '    diagnostic: RASTERS[RASTER_NAME].diagnostic,';
const KEEPS = Object.freeze([
  '  scene.applySourceAA(4);',
  'sourceAA.actualSamples !== 4',
  "  scene.applyDetailProfile('high');",
  'fourActor',
  'applySourceAA(4)',
  'knownA2cPreserved',
]);
const BANNED = Object.freeze(['matteRoom', 'SUPERSAMPLE-SOURCE-V1', 'setSupersampleSource', 'REALISM-OCULAR-V1']);

function count(hay, needle) {
  let n = 0, i = 0;
  for (;;) { const j = hay.indexOf(needle, i); if (j === -1) return n; n++; i = j + needle.length; }
}

function shadowCall(size, stride) {
  return `  const shadow = scene.configureShadows(${size}, ${stride}, false); /* REALISM-LIGHTING-V1 size=${size} stride=${stride} (was 2048 stride-2; ward-only single factor) */`;
}

function receiptAdd(size, stride) {
  return `    diagnostic: RASTERS[RASTER_NAME].diagnostic,
    lightingSource: Object.freeze({ arm: 'lighting-s1-v1', size: ${size}, stride: ${stride}, setter: 'configureShadows-v1' }), /* REALISM-LIGHTING-V1 witness (top-level; stock drivers ignore unknown fields) */`;
}

function applyWard(text, size, stride) {
  if (count(text, SHADOW_OLD) !== 1) throw new Error('ward anchor drift: shadow call (want exactly 1x 2048 stride-2 stock)');
  if (count(text, RECEIPT_OLD) !== 1) throw new Error('ward anchor drift: fourActor receipt (want exactly 1x staged input)');
  for (const k of KEEPS) if (!text.includes(k)) throw new Error(`ward preservation anchor lost: ${k.slice(0, 48)}`);
  for (const b of BANNED) if (text.includes(b)) throw new Error(`ward refused: banned/disjoint token present: ${b}`);
  if (text.includes('REALISM-LIGHTING-V1')) throw new Error('ward already patched (refusing double-apply)');
  const guard = 'shadow.shadowMap[0] !== 2048 || shadow.shadowMap[1] !== 2048 || shadow.stride !== 2 || shadow.frozen !== false';
  if (count(text, guard) !== 1) throw new Error('ward shadow validation anchor drift');
  text = text.replace(SHADOW_OLD, shadowCall(size, stride)).replace(RECEIPT_OLD, receiptAdd(size, stride))
    .replace(guard, 'shadow.shadowMap[0] !== ' + size + ' || shadow.shadowMap[1] !== ' + size + ' || shadow.stride !== ' + stride + ' || shadow.frozen !== false')
    .replace('live 2048 stride-2 shadow map not set', 'live ' + size + ' stride-' + stride + ' shadow map not set');
  if (count(text, 'REALISM-LIGHTING-V1') !== 2) throw new Error('ward marker count drift (want 2)');
  return text;
}

const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i === -1 ? null : (args[i + 1] ?? null); };
try {
  if (!args.includes('--shadow')) throw new Error('usage: --shadow (--check --in FILE | --in FILE --out FILE) --size 2048|4096 --stride 1');
  const size = Number(get('--size')), stride = Number(get('--stride'));
  if (!SIZES.includes(size)) throw new Error('--size must be 2048|4096 (one rung per invocation)');
  if (stride !== 1) throw new Error('--stride must be 1 (stride-1 live shadows; base stays stock stride-2)');
  const fin = get('--in');
  if (!fin) throw new Error('usage: --in FILE required');
  const src = fs.readFileSync(fin, 'utf8');
  if (args.includes('--check')) {
    const counts = { shadow: count(src, SHADOW_OLD), receipt: count(src, RECEIPT_OLD) };
    console.log(JSON.stringify({ scope: 'lighting-ward-check', in: fin, size, stride, counts }));
    process.exit(counts.shadow === 1 && counts.receipt === 1 ? 0 : 1);
  }
  const fout = get('--out');
  if (!fout) throw new Error('usage: --out FILE required');
  fs.writeFileSync(fout, applyWard(src, size, stride));
  console.log(JSON.stringify({ scope: 'lighting-ward-apply', in: fin, out: fout, size, stride }));
} catch (e) {
  console.error(`apply-lighting-overlay: FATAL ${e && e.message ? e.message : e}`);
  process.exit(1);
}
