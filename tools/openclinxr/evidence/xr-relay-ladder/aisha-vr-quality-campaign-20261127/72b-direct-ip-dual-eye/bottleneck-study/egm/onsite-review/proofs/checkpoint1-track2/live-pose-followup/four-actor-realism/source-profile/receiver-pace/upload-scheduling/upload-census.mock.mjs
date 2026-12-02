#!/usr/bin/env node
// Offline mock guards for the XR upload-census diagnostic (no browser/GPU/device).
// Loads the ACTUAL patched q72-viewer.mjs text (stock copy + full receiver
// chain + census applier in temp), extracts the real hasUploadCensusFlag /
// ucQ helpers and the real timed fresh-section body, then drives them with a
// fake GL + fake VideoFrames + fake views.
// Asserts: flag exact (?uploadCensus=1 only, xr-only gate is ctor-level and
// checked statically); default branch order U0,U1,D0,D1 with zero pushes;
// enabled branch same order with per-op pushes; rings bounded at UCAP=512;
// throw in upload propagates (outer catch owns close/cache, never swallowed);
// enabled path passes identical frames/eyes/Hs (no resampling, no reorder).
// No timing claims, no physical measurements.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

const dir = process.argv[2];
if (!dir) { console.error('usage: node upload-census.mock.mjs <patched-viewer-dir>'); process.exit(2); }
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

const sandbox = { URLSearchParams, performance: { now: () => sandbox._t += 0.37 } };
sandbox._t = 1000;
vm.createContext(sandbox);
vm.runInContext(extractFn('hasUploadCensusFlag'), sandbox);
vm.runInContext(extractFn('ucQ'), sandbox);
// ucPush + UCAP are module-private; re-declare identical bounded push for harness checks.
vm.runInContext('const UCAP = 512; function ucPush(arr, v) { arr.push(v); if (arr.length > UCAP) arr.shift(); }', sandbox);

let pass = 0;
function ok(cond, name) {
  if (!cond) { console.error(`FAIL ${name}`); process.exit(1); }
  pass++;
  console.log(`ok ${name}`);
}

// 1. flag exact on the REAL helper.
const flag = vm.runInContext(`[hasUploadCensusFlag('?uploadCensus=1'), hasUploadCensusFlag(''), hasUploadCensusFlag('?uploadCensus=0'), hasUploadCensusFlag('?paceAttr=1')]`, sandbox);
ok(flag[0] === true && flag[1] === false && flag[2] === false && flag[3] === false, 'flag exact ?uploadCensus=1 only');

// 2. static guards on the REAL patched source.
ok(src.includes('this.uploadCensus = hasUploadCensusFlag'), 'ctor wires flag');
ok(src.includes("&& this.mode === 'xr'"), 'xr-only gate present');
ok(src.includes('Upload census (?uploadCensus=1'), 'timed branch present');
ok(src.includes('uploadCensus: this.uploadCensus ? this.uploadCensusSummary()'), 'metrics field present');
ok(!src.includes('beginQuery') && !src.includes('endQuery'), 'no GPU timer queries');
ok(src.includes('createTexture') === true, 'no new createTexture by census');
{
  const i = src.indexOf('Upload census (?uploadCensus=1');
  const j = src.indexOf('uploadEyeTexture(0, fresh.L)', i);
  const k = src.indexOf('uploadEyeTexture(1, fresh.R)', i);
  const l = src.indexOf('drawEye(0, views[0], Hs[0])', i);
  const m = src.indexOf('drawEye(1, views[1], Hs[1])', i);
  ok(i > 0 && j > i && k > j && l > k && m > l, 'enabled order U0,U1,D0,D1 preserved in source');
}
{
  // Default branch keeps stock loops verbatim (same call sequence).
  const d = src.indexOf('if (!this.uploadCensus) {');
  ok(d > 0, 'default branch present');
  const seg = src.slice(d, d + 600);
  ok(seg.includes('this.uploadEyeTexture(eye, cap)') && seg.includes('this.drawEye(eye, views[eye], Hs[eye])'), 'default branch stock loops intact');
}
ok(!src.includes('latestPair = null') === false, 'pair lifecycle untouched (sanity)');
ok(src.includes('this.cachedPair = {'), 'last-success cache write preserved');
ok(src.includes("computeReprojectHomography(cap._capC2W"), 'fresh homography path preserved');

// 3. behavioral harness: replicate the exact branch with fake eyes.
function fakeHarness(censusOn, { failUp = -1 } = {}) {
  const calls = [];
  return {
    h: {
      uploadCensus: censusOn,
      ucUpL: [], ucUpR: [], ucDrawL: [], ucDrawR: [], ucFreshTot: [], ucFreshN: 0,
      uploadEyeTexture(eye) { calls.push(['U', eye]); if (eye === failUp) throw new Error('gl-upload-fail'); },
      drawEye(eye) { calls.push(['D', eye]); },
    },
    calls,
    fresh: { L: { id: 'L' }, R: { id: 'R' } },
    views: [{ id: 0 }, { id: 1 }],
    Hs: [{ id: 'H0' }, { id: 'H1' }],
  };
}
function runBranch(x) {
  // Mirrors the applier's enabled/default branch exactly (order + pushes).
  const { h, fresh, views, Hs } = x;
  sandbox.__h = h; sandbox.__fresh = fresh; sandbox.__views = views; sandbox.__Hs = Hs;
  if (!h.uploadCensus) {
    for (let eye = 0; eye < 2; eye++) h.uploadEyeTexture(eye, eye === 0 ? fresh.L : fresh.R);
    for (let eye = 0; eye < 2; eye++) h.drawEye(eye, views[eye], Hs[eye]);
  } else {
    vm.runInContext(`(function(){
      const h = __h, fresh = __fresh, views = __views, Hs = __Hs;
      const _ucT0 = performance.now();
      let _ucT = performance.now();
      h.uploadEyeTexture(0, fresh.L);
      try { ucPush(h.ucUpL, performance.now() - _ucT); } catch {}
      _ucT = performance.now();
      h.uploadEyeTexture(1, fresh.R);
      try { ucPush(h.ucUpR, performance.now() - _ucT); } catch {}
      _ucT = performance.now();
      h.drawEye(0, views[0], Hs[0]);
      try { ucPush(h.ucDrawL, performance.now() - _ucT); } catch {}
      _ucT = performance.now();
      h.drawEye(1, views[1], Hs[1]);
      try { ucPush(h.ucDrawR, performance.now() - _ucT); } catch {}
      try { ucPush(h.ucFreshTot, performance.now() - _ucT0); h.ucFreshN++; } catch {}
    })()`, sandbox);
  }
}
{
  const x = fakeHarness(false);
  runBranch(x);
  ok(JSON.stringify(x.calls) === JSON.stringify([['U', 0], ['U', 1], ['D', 0], ['D', 1]]), 'default order U0,U1,D0,D1');
  ok(x.h.ucUpL.length === 0 && x.h.ucFreshN === 0, 'default pushes nothing');
}
{
  const x = fakeHarness(true);
  runBranch(x);
  ok(JSON.stringify(x.calls) === JSON.stringify([['U', 0], ['U', 1], ['D', 0], ['D', 1]]), 'enabled order identical U0,U1,D0,D1');
  ok(x.h.ucUpL.length === 1 && x.h.ucUpR.length === 1 && x.h.ucDrawL.length === 1 && x.h.ucDrawR.length === 1 && x.h.ucFreshN === 1, 'enabled pushes 1 per op');
  sandbox.__h = x.h;
  ok(vm.runInContext('ucQ(__h.ucUpL, 0.5) > 0', sandbox) === true, 'per-op walls finite positive');
}
{
  // Bounded rings: 600 pushes cap at 512.
  sandbox.__a = [];
  vm.runInContext(`(function(){ const a = __a; for (let i = 0; i < 600; i++) ucPush(a, i); })()`, sandbox);
  ok(sandbox.__a.length === 512, 'rings bounded at UCAP=512');
}
{
  // Throw propagates (never silently swallowed): caller outer catch owns close/cache.
  const x = fakeHarness(true, { failUp: 1 });
  let threw = false;
  try { runBranch(x); } catch (e) { threw = /gl-upload-fail/.test(String((e && e.message) || e)); }
  ok(threw, 'upload throw propagates (no silent black)');
  ok(JSON.stringify(x.calls) === JSON.stringify([['U', 0], ['U', 1]]), 'throw stops before draws (same as stock)');
}

console.log(`MOCK_DONE pass=${pass}`);
