// apply-softshadow-overlay.mjs — fail-closed REALISM-SOFTSHADOW overlay (realism-soft-shadows/ only).
// Ward-only single-factor change on PRIVATE staged copies (per-job TMPDIR or the
// coordinator's staged mac-lane copy): installs the pinned stable-pcf.ts
// receiver-plane-corrected circular PCF kernel (codex/humanoid-lod @ 89c34be9c)
// into this ward page's THREE.ShaderChunk BEFORE first compile, at the ORIGINAL
// 2048 stride-2 shadow setting (configureShadows call byte-untouched).
// Sealed scene bytes, materials, geometry, camera, output size untouched.
// No output transform or global renderer setting is changed (no
// outputColorSpace/toneMapping/shadowMap.type edits; no shadow reconfig).
//
//   node apply-softshadow-overlay.mjs --softshadow --in FILE --out FILE --taps 29|13|5
//   node apply-softshadow-overlay.mjs --softshadow --check --in FILE --taps 29|13
import fs from 'node:fs';

const TAPS_ALLOW = Object.freeze([29, 13, 5]);
const IMPORT_OLD = "import { rewriteDarkDirectional, installDarkDirectional } from '/aa-dark-directional.mjs';";
const SHADOW_OLD = '  const shadow = scene.configureShadows(2048, 2, false);';
const FOUR_ACTOR_LINE = '    fourActor: scene.actorStudy ? scene.actorStudy() : { count: 1 },';
const KEEPS = Object.freeze([
  '  scene.applySourceAA(4);',
  'sourceAA.actualSamples !== 4',
  "  scene.applyDetailProfile('high');",
  'fourActor',
  'applySourceAA(4)',
  'knownA2cPreserved',
]);
const BANNED = Object.freeze([
  'matteRoom',
  'SUPERSAMPLE',
  'setSupersampleSource',
  'REALISM-LIGHTING-V1',
  'REALISM-OCULAR-V1',
  'outputColorSpace =',
  'outputColorSpace=',
  'toneMapping =',
  'toneMapping=',
  'shadowMap.type',
  'shadowMap.enabled',
]);
const ADDED_BANNED = Object.freeze(['outputColorSpace', 'toneMapping', 'renderer.', 'shadowMap.type', 'shadowMap.enabled', 'shadowMap.needsUpdate']);

function count(hay, needle) {
  let n = 0, i = 0;
  for (;;) { const j = hay.indexOf(needle, i); if (j === -1) return n; n++; i = j + needle.length; }
}

function armId(taps) { return taps === 29 ? 'softshadow-s29-v1' : taps === 13 ? 'softshadow-s13-v1' : 'softshadow-s5-v1'; }

// Exact reuse of the pinned algorithm (89c34be9c stable-pcf.ts): fixed circular
// kernel + receiver-plane slope correction, no per-pixel disk rotation.
// 29-tap: 7x7 with x^2+y^2<=9 (29 points), offset scale radius/3.
// 13-tap (compact contingency, same algorithm): 5x5 with x^2+y^2<=4 (13 points),
// offset scale radius/2. Same frustum guard, same plane-bias clamp, same extent.
// 5-tap (bounded low-cost, same sample count as stock rotating PCF): 3x3 with
// x^2+y^2<=1 (5 points: center + 4 cardinals), offset scale radius/1. Same
// receiver-plane derivatives (dFdx/dFdy slope), same clamp, same guard, same
// footprint (max offset 1x radius, matching the stock vogel extent). Tap count
// equals stock (5 vs 5) but positions are fixed and plane-corrected, so this is
// NOT a claim of equal optical quality — only the same sample-count cost class.
function loopSrc(taps) {
  if (taps === 5) {
    return 'for ( int y = -1; y <= 1; ++y ) {\n      for ( int x = -1; x <= 1; ++x ) {\n        if ( x * x + y * y <= 1 ) {\n          vec2 offset = vec2( x, y ) * radius;\n          float planeBias = clamp( dot( slope, offset ), -0.006, 0.006 );\n          visibility += texture( shadowMap, vec3( shadowCoord.xy + offset, shadowCoord.z + planeBias ) );\n        }\n      }\n    }';
  }
  if (taps === 29) {
    return 'for ( int y = -3; y <= 3; ++y ) {\n      for ( int x = -3; x <= 3; ++x ) {\n        if ( x * x + y * y <= 9 ) {\n          vec2 offset = vec2( x, y ) * radius / 3.0;\n          float planeBias = clamp( dot( slope, offset ), -0.006, 0.006 );\n          visibility += texture( shadowMap, vec3( shadowCoord.xy + offset, shadowCoord.z + planeBias ) );\n        }\n      }\n    }';
  }
  return 'for ( int y = -2; y <= 2; ++y ) {\n    for ( int x = -2; x <= 2; ++x ) {\n      if ( x * x + y * y <= 4 ) {\n        vec2 offset = vec2( x, y ) * radius / 2.0;\n        float planeBias = clamp( dot( slope, offset ), -0.006, 0.006 );\n        visibility += texture( shadowMap, vec3( shadowCoord.xy + offset, shadowCoord.z + planeBias ) );\n      }\n    }\n  }';
}

function installerBlock(taps) {
  const divisor = taps === 29 ? '29.0' : taps === 13 ? '13.0' : '5.0';
  const lines = [
    "// REALISM-SOFTSHADOW-V1: ward-scoped stable-PCF installer (private overlay only).",
    "// Exact reuse of the pinned stable-pcf.ts algorithm (codex/humanoid-lod @ 89c34be9c",
    "// tools/openclinxr/evidence/makehuman-meshopt-study/realism-light/stable-pcf.ts):",
    "// fixed circular kernel + receiver-plane slope correction (dFdx/dFdy), no per-pixel",
    "// disk rotation (no IGN crawl). Scoped to this ward page's THREE instance (the pinned",
    "// super-three served by ward-server); touches no renderer state and reconfigures no",
    "// shadows (the configureShadows call below is byte-untouched). Installed before the",
    "// first warmup draw so all programs compile once with the patched chunk.",
    'function installWardStablePcf(THREE, taps) {',
    '  if (taps !== ' + taps + ') throw new Error("softshadow: taps must be ' + taps + ' (one isolated arm per staging)");',
    '  const chunk = THREE && THREE.ShaderChunk && THREE.ShaderChunk.shadowmap_pars_fragment;',
    "  if (typeof chunk !== 'string') throw new Error('softshadow: ShaderChunk.shadowmap_pars_fragment unavailable');",
    '  const signature = "float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {";',
    '  const start = chunk.indexOf(signature);',
    '  const end = chunk.indexOf("#elif defined( SHADOWMAP_TYPE_VSM )", start);',
    '  if (start < 0 || end < 0 || !chunk.slice(start, end).includes("vogelDiskSample( 4, 5, phi )")) {',
    "    throw new Error('softshadow: expected pinned shadow chunk before research kernel (three pin drift?)');",
    '  }',
    '  const loop = "' + loopSrc(taps).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n') + '";',
    '  const kernel = "\\n// A fixed circular kernel avoids screen-space grain from rotating a sparse disk per pixel.\\n// The receiver-plane correction samples each tap at the local projected depth of the skin.\\n"',
    '    + signature + "\\n  shadowCoord.xyz /= shadowCoord.w;\\n  shadowCoord.z += shadowBias;\\n"',
    '    + "  vec3 dx = dFdx( shadowCoord.xyz );\\n  vec3 dy = dFdy( shadowCoord.xyz );\\n"',
    '    + "  float determinant = dx.x * dy.y - dx.y * dy.x;\\n"',
    '    + "  vec2 slope = abs( determinant ) > 1e-10\\n"',
    '    + "    ? vec2( dx.z * dy.y - dx.y * dy.z, dx.x * dy.z - dx.z * dx.y ) / determinant\\n"',
    '    + "    : vec2( 0.0 );\\n"',
    '    + "  vec2 radius = shadowRadius / shadowMapSize;\\n"',
    '    + "  bool inFrustum = all( greaterThanEqual( shadowCoord.xyz, vec3( 0.0 ) ) )\\n"',
    '    + "    && all( lessThanEqual( shadowCoord.xyz, vec3( 1.0 ) ) );\\n"',
    '    + "  if ( !inFrustum ) return 1.0;\\n  float visibility = 0.0;\\n  " + loop + "\\n"',
    '    + "  return mix( 1.0, visibility / ' + divisor + ', shadowIntensity );\\n\\n}\\n\\n";',
    '  THREE.ShaderChunk.shadowmap_pars_fragment = chunk.slice(0, start) + kernel + chunk.slice(end);',
    '  return {',
    "    receipt: Object.freeze({ arm: '" + armId(taps) + "', taps: " + taps + ", kernel: 'stable-pcf-circular-receiver-plane',",
    "      size: 2048, stride: 2, shadowPin: '89c34be9c',",
    "      source: 'tools/openclinxr/evidence/makehuman-meshopt-study/realism-light/stable-pcf.ts',",
    "      setter: 'installWardStablePcf-v1' }),",
    '  };',
    '}',
  ];
  return lines.join('\n');
}

function installCall(taps) {
  return '  const softShadow = installWardStablePcf(THREE, ' + taps + '); /* REALISM-SOFTSHADOW-V1 arm=' + armId(taps) + ' (filter-only; 2048 stride-2 unchanged) */\n'
    + '  { const _actorStudyPrev = scene.actorStudy.bind(scene); scene.actorStudy = () => ({ ..._actorStudyPrev(), softShadow: softShadow.receipt }); } /* REALISM-SOFTSHADOW-V1 witness (rides fourActor; stock drivers unmodified) */';
}

function applyWard(text, taps) {
  if (count(text, IMPORT_OLD) !== 1) throw new Error('ward anchor drift: dark-directional import (want exactly 1x)');
  if (count(text, SHADOW_OLD) !== 1) throw new Error('ward anchor drift: shadow call (want exactly 1x stock 2048 stride-2)');
  if (count(text, FOUR_ACTOR_LINE) !== 1) throw new Error('ward anchor drift: fourActor receipt (want exactly 1x staged four-actor input)');
  for (const k of KEEPS) if (!text.includes(k)) throw new Error('ward preservation anchor lost: ' + k.slice(0, 48));
  for (const b of BANNED) if (text.includes(b)) throw new Error('ward refused: banned/disjoint token present: ' + b);
  if (text.includes('REALISM-SOFTSHADOW-V1')) throw new Error('ward already patched (refusing double-apply)');
  text = text.replace(IMPORT_OLD, IMPORT_OLD + '\n' + installerBlock(taps));
  text = text.replace(SHADOW_OLD, SHADOW_OLD + '\n' + installCall(taps));
  if (count(text, 'REALISM-SOFTSHADOW-V1') !== 3) throw new Error('ward marker count drift (want 3)');
  const inserted = installerBlock(taps) + '\n' + installCall(taps);
  for (const b of ADDED_BANNED) {
    if (inserted.includes(b)) throw new Error('added code carries forbidden renderer token: ' + b);
  }
  if (count(text, 'installWardStablePcf(THREE, ' + taps + ')') !== 1) throw new Error('install call drift (want 1x)');
  return text;
}

const args = process.argv.slice(2);
const get = (k) => { const i = args.indexOf(k); return i === -1 ? null : (args[i + 1] ?? null); };
try {
  if (!args.includes('--softshadow')) throw new Error('usage: --softshadow (--check --in FILE | --in FILE --out FILE) --taps 29|13|5');
  const taps = Number(get('--taps'));
  if (!TAPS_ALLOW.includes(taps)) throw new Error('--taps must be 29|13|5 (one isolated arm per staging)');
  const fin = get('--in');
  if (!fin) throw new Error('usage: --in FILE required');
  const src = fs.readFileSync(fin, 'utf8');
  if (args.includes('--check')) {
    const counts = { import: count(src, IMPORT_OLD), shadow: count(src, SHADOW_OLD), fourActor: count(src, FOUR_ACTOR_LINE) };
    console.log(JSON.stringify({ scope: 'softshadow-ward-check', in: fin, taps, counts }));
    process.exit(counts.import === 1 && counts.shadow === 1 && counts.fourActor === 1 ? 0 : 1);
  }
  const fout = get('--out');
  if (!fout) throw new Error('usage: --out FILE required');
  fs.writeFileSync(fout, applyWard(src, taps));
  console.log(JSON.stringify({ scope: 'softshadow-ward-apply', in: fin, out: fout, taps, arm: armId(taps) }));
} catch (e) {
  console.error('apply-softshadow-overlay: FATAL ' + (e && e.message ? e.message : e));
  process.exit(1);
}
