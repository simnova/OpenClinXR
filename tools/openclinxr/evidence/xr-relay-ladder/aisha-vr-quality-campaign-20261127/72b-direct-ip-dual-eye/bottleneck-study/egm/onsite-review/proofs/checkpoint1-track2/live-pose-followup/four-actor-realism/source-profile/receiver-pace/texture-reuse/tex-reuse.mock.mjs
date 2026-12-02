#!/usr/bin/env node
// Offline mock guards for the texture-reuse diagnostic (no browser/GPU/device).
// Loads the ACTUAL patched q72-viewer.mjs text ( stock copy + applier in temp ),
// extracts the real hasTexReuseFlag / texFrameKey helpers and the real
// uploadEyeTexture body, then drives them with a fake GL + fake VideoFrames.
// Asserts: first upload allocates; exact reuse subimages; raster change
// reallocates; unknown size falls back to stock; subimage failure falls back
// once then counts; double failure throws (proven fail guard, never black).
// No timing claims, no physical measurements.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const dir = process.argv[2];
if (!dir) { console.error('usage: node tex-reuse.mock.mjs <patched-viewer-dir>'); process.exit(2); }
const src = readFileSync(join(dir, 'q72-viewer.mjs'), 'utf8');

function extractFn(name) {
  const marker = `export function ${name}(`;
  const i = src.indexOf(marker);
  if (i < 0) throw new Error(`helper missing: ${name}`);
  const bodyStart = src.indexOf('{', i);
  let depth = 0;
  for (let j = bodyStart; j < src.length; j++) {
    if (src[j] === '{') depth++;
    if (src[j] === '}') { depth--; if (depth === 0) return src.slice(i, j + 1).replace('export function', 'function'); }
  }
  throw new Error(`unbalanced: ${name}`);
}
function extractMethod() {
  const marker = '  uploadEyeTexture(eye, frame) {';
  const i = src.indexOf(marker);
  if (i < 0) throw new Error('uploadEyeTexture missing');
  const bodyStart = src.indexOf('{', i);
  let depth = 0;
  for (let j = bodyStart; j < src.length; j++) {
    if (src[j] === '{') depth++;
    if (src[j] === '}') { depth--; if (depth === 0) return src.slice(i, j + 1); }
  }
  throw new Error('unbalanced uploadEyeTexture');
}

const sandbox = { URLSearchParams };
vm.createContext(sandbox);
// Provide URLSearchParams + globalThis.location stub inside the VM.
vm.runInContext(extractFn('hasTexReuseFlag'), sandbox);
vm.runInContext(extractFn('texFrameKey'), sandbox);
const methodSrc = extractMethod();
// Wrap the extracted class method into a callable function of (eye, frame).
const wrapped = methodSrc
  .replace('  uploadEyeTexture(eye, frame) {', 'function __upload(eye, frame) {')
  .replaceAll('texFrameKey(', '__texFrameKey(');
vm.runInContext(wrapped, sandbox);
vm.runInContext('var __texFrameKey = texFrameKey;', sandbox);

let pass = 0;
function ok(cond, name) {
  if (!cond) { console.error(`FAIL ${name}`); process.exit(1); }
  pass++;
  console.log(`ok ${name}`);
}

// --- helper guards on the real texFrameKey ---
const key = vm.runInContext(`(function(){
  const f = (o) => texFrameKey(o);
  return [
    f({ codedWidth: 1792, codedHeight: 1792, displayWidth: 1792, displayHeight: 1792, visibleRect: { width: 1792, height: 1792 }, format: 'NV12' }),
    f({ codedWidth: 1792, codedHeight: 1792, displayWidth: 1792, displayHeight: 1792, visibleRect: { width: 1792, height: 1792 }, format: 'NV12' }),
    f({ codedWidth: 1792, codedHeight: 1792, displayWidth: 1792, displayHeight: 1792, visibleRect: { width: 1600, height: 1792 }, format: 'NV12' }),
    f(null),
    f({ codedWidth: 1792, codedHeight: 1792, displayWidth: 1792, displayHeight: 1792 }),
  ];
})()`, sandbox);
ok(typeof key[0] === 'string' && key[0] === key[1], 'key stable on exact match');
ok(key[2] === null, 'letterbox crop returns null (fallback)');
ok(key[3] === null, 'null frame returns null');
ok(key[4] === null, 'missing visibleRect returns null');

// --- flag guard on the real hasTexReuseFlag ---
const flag = vm.runInContext(`[hasTexReuseFlag('?texReuse=1'), hasTexReuseFlag(''), hasTexReuseFlag('?texReuse=0')]`, sandbox);
ok(flag[0] === true && flag[1] === false && flag[2] === false, 'flag exact ?texReuse=1 only');

// --- upload behavior with fake GL ---
function fakeGL({ failSub = false, failImage = false } = {}) {
  return {
    calls: [],
    TEXTURE_2D: 3553, SRGB8_ALPHA8: 35907, RGBA: 6408, UNSIGNED_BYTE: 5121,
    bindTexture() { this.calls.push(['bind']); },
    texImage2D() { this.calls.push(['image']); if (failImage) throw new Error('gl-image-fail'); },
    texSubImage2D() { this.calls.push(['sub']); if (failSub) throw new Error('gl-sub-fail'); },
  };
}
function harness(gl, reuse = true) {
  return {
    gl, rtex: [{}, {}], texReuse: reuse,
    texWitness: [null, null], texReuseAllocs: 0, texReuseSubImgs: 0, texReuseFallbacks: 0,
  };
}
function callUpload(h, eye, frame) {
  sandbox.__h = h; sandbox.__eye = eye; sandbox.__frame = frame;
  return vm.runInContext(`__upload.call(__h, __eye, __frame)`, sandbox);
}
const F = (w, h, fmt = 'NV12') => ({ codedWidth: w, codedHeight: h, displayWidth: w, displayHeight: h, visibleRect: { width: w, height: h }, format: fmt });

// 1. stock path unchanged: flag off always texImage2D, no counters.
{
  const gl = fakeGL();
  const h = harness(gl, false);
  callUpload(h, 0, F(1792, 1792));
  callUpload(h, 0, F(1792, 1792));
  ok(gl.calls.filter((c) => c[0] === 'image').length === 2 && gl.calls.filter((c) => c[0] === 'sub').length === 0, 'stock path: two texImage2D, zero subimage');
  ok(h.texReuseAllocs === 0 && h.texReuseSubImgs === 0 && h.texReuseFallbacks === 0, 'stock path: counters untouched');
}

// 2. enabled: first allocates, exact reuse subimages, per-eye witness separate.
{
  const gl = fakeGL();
  const h = harness(gl, true);
  callUpload(h, 0, F(1792, 1792));
  callUpload(h, 0, F(1792, 1792));
  callUpload(h, 1, F(1792, 1792));
  ok(gl.calls.filter((c) => c[0] === 'image').length === 2, 'enabled: first-per-eye allocates (2 images)');
  ok(gl.calls.filter((c) => c[0] === 'sub').length === 1, 'enabled: exact repeat subimages (1 sub)');
  ok(h.texReuseAllocs === 2 && h.texReuseSubImgs === 1, 'enabled: allocs=2 subimgs=1');
}

// 3. raster change reallocates (no resize, stock allocate again).
{
  const gl = fakeGL();
  const h = harness(gl, true);
  callUpload(h, 0, F(1792, 1792));
  callUpload(h, 0, F(1792, 1792));
  callUpload(h, 0, F(1600, 1600));
  ok(gl.calls.filter((c) => c[0] === 'image').length === 2, 'raster change: reallocates via texImage2D');
  ok(gl.calls.filter((c) => c[0] === 'sub').length === 1, 'raster change: prior reuse kept, no sub after change');
  ok(h.texReuseAllocs === 2 && h.texReuseSubImgs === 1, 'raster change: counters allocs=2 subimgs=1');
}

// 4. unknown size falls back to stock (image) and does not poison witness.
{
  const gl = fakeGL();
  const h = harness(gl, true);
  callUpload(h, 0, F(1792, 1792));
  callUpload(h, 0, { codedWidth: 1792, codedHeight: 1792 }); // unknown display/visible
  callUpload(h, 0, F(1792, 1792));
  ok(gl.calls.filter((c) => c[0] === 'sub').length === 0, 'unknown size: never subimages');
  ok(gl.calls.filter((c) => c[0] === 'image').length === 3, 'unknown size: all stock allocates');
  ok(h.texReuseFallbacks === 1 && h.texReuseAllocs === 2, 'unknown size: fallbacks=1 allocs=2');
}

// 5. proven fail guard: subimage throws -> one stock realloc succeeds.
{
  const gl = fakeGL({ failSub: true });
  const h = harness(gl, true);
  callUpload(h, 0, F(1792, 1792));
  callUpload(h, 0, F(1792, 1792)); // sub fails -> realloc image
  ok(gl.calls.filter((c) => c[0] === 'sub').length === 1, 'fail guard: sub attempted once');
  ok(gl.calls.filter((c) => c[0] === 'image').length === 2, 'fail guard: fell back to one realloc');
  ok(h.texReuseAllocs === 2 && h.texReuseSubImgs === 0, 'fail guard: counted as alloc, not sub');
}

// 6. double failure throws (never silently accepts black): seed a good
// allocation, then fail BOTH subimage and the fallback realloc.
{
  const gl = fakeGL();
  const h = harness(gl, true);
  callUpload(h, 0, F(1792, 1792)); // seeds witness
  gl.texSubImage2D = function () { this.calls.push(['sub']); throw new Error('gl-sub-fail'); };
  gl.texImage2D = function () { this.calls.push(['image']); throw new Error('gl-image-fail'); };
  let threw = false;
  try { callUpload(h, 0, F(1792, 1792)); }
  catch (e) { threw = /texSubImage2D\+realloc/.test(String((e && e.message) || e)); }
  ok(threw, 'double failure: sub+realloc failure throws (no silent black)');
}

console.log(`MOCK_DONE pass=${pass}`);
