#!/usr/bin/env node
// Exact-picture one-factor early-RAF receiver scheduling candidate.
// Target: q72-viewer.mjs on the ACTIVE FULL viewer chain (stock viewer.patch +
// projection-integrated.patch + pace-attr applier + tex-reuse applier +
// live-viewer.patch + ward-live.patch, i.e. the receiver-chain interleave
// output). Idempotent: skips blocks already present.
// Verifies each anchor is present exactly once, else fails loudly.
// Usage: node apply-early-raf.mjs <viewer-dir>   (edits q72-viewer.mjs in place)
// Opt-in: page query earlyRaf=1 only, honored ONLY in xr mode. Default absent:
// zero behavior change (late RAF after draw, identical call order).
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('usage: node apply-early-raf.mjs <viewer-dir>'); process.exit(2); }
const file = join(dir, 'q72-viewer.mjs');
let src = readFileSync(file, 'utf8');
let applied = 0;

function insertOnce(name, anchor, block, { before = false, sentinel = null } = {}) {
  const sig = sentinel ?? block.slice(0, 64);
  if (src.includes(sig)) { console.log(`SKIP ${name} (already present)`); return; }
  const idx = src.indexOf(anchor);
  if (idx < 0) { console.error(`ANCHOR_MISSING ${name}`); process.exit(1); }
  if (src.indexOf(anchor, idx + 1) >= 0) { console.error(`ANCHOR_AMBIGUOUS ${name}`); process.exit(1); }
  const at = before ? idx : idx + anchor.length;
  src = src.slice(0, at) + block + src.slice(at);
  applied++;
  console.log(`OK ${name}`);
}

function replaceOnce(name, anchor, replacement, { sentinel = null } = {}) {
  const sig = sentinel ?? replacement.slice(0, 64);
  if (src.includes(sig)) { console.log(`SKIP ${name} (already present)`); return; }
  const idx = src.indexOf(anchor);
  if (idx < 0) { console.error(`ANCHOR_MISSING ${name}`); process.exit(1); }
  if (src.indexOf(anchor, idx + 1) >= 0) { console.error(`ANCHOR_AMBIGUOUS ${name}`); process.exit(1); }
  src = src.slice(0, idx) + replacement + src.slice(idx + anchor.length);
  applied++;
  console.log(`OK ${name}`);
}

// 1. Opt-in flag, before the stable WIRE-reader comment (present on stock and
// on the full live chain; verified by receiver preflight).
const A = `// Default-off early-RAF receiver scheduling: explicit page query earlyRaf=1 only,
// honored ONLY in xr mode. Default absent: zero behavior change (late RAF after
// draw, identical call order). One-factor candidate: schedule the next XR RAF
// immediately after the running+generation guard, before the pose+draw block.
export function hasEarlyRafFlag(pageSearch) {
  try {
    const q = new URLSearchParams(pageSearch || '');
    if (q.get('earlyRaf') === '1') return true;
  } catch { /* no page query */ }
  return false;
}

`;
insertOnce('flag', '// Read one WIRE frame stream: 176-B header, then hvcC + AU payloads, then FIN.', A, { before: true });

// 2. Constructor state, right after the drop-log throttle field (survives the
// pace/tex interleave; insert lands before those blocks, order-independent).
const B = `
    // Early-RAF opt-in (?earlyRaf=1, xr-only). Default off: flag false,
    // counter zero, tick takes the stock late-schedule path exactly.
    this.earlyRaf = hasEarlyRafFlag(globalThis.location?.search) && this.mode === 'xr';
    this.earlyRafQueued = 0; // scalar only: early-scheduled callbacks, no per-frame log.`;
insertOnce('ctor-state', '    this._lastDropLogAt = 0;  // throttle dependency-drop logs (no per-frame log)', B);

// 3. Tick: schedule next RAF early (opt-in) while keeping the stock late path
// byte-equivalent when the flag is off. Exactly one queued callback on success:
// early success skips the late schedule; early failure falls through to the
// single late schedule (preserves stock throw + current-frame draw).
// updateTargetFrameRate(90) stays after onXRFrame (same order vs render).
// No timer, no new API, no draw suppression, no quality mutation.
const TICK_ANCHOR = `    let first = true;
    const tick = (t, frame) => {
      if (!this.running || gen !== this.gen) return;
      try { this.onXRFrame(t, frame); } catch (e) { this.noteDrawError(e); }
      if (first) {
        first = false;
        try { session.updateTargetFrameRate?.(90); } catch { /* native 90 best-effort */ }
      }
      session.requestAnimationFrame(tick);
    };`;

const TICK_REPLACEMENT = `    let first = true;
    const tick = (t, frame) => {
      if (!this.running || gen !== this.gen) return;
      let earlyQueued = false;
      if (this.earlyRaf) {
        try { session.requestAnimationFrame(tick); earlyQueued = true; } catch { /* fall through to single late schedule */ }
        if (earlyQueued) { try { this.earlyRafQueued++; } catch { /* counter-only */ } }
      }
      try { this.onXRFrame(t, frame); } catch (e) { this.noteDrawError(e); }
      if (first) {
        first = false;
        try { session.updateTargetFrameRate?.(90); } catch { /* native 90 best-effort */ }
      }
      if (!earlyQueued) session.requestAnimationFrame(tick);
    };`;

replaceOnce('tick-early-raf', TICK_ANCHOR, TICK_REPLACEMENT, { sentinel: 'let earlyQueued = false;' });

writeFileSync(file, src);
console.log(`APPLIER_DONE applied=${applied} file=${file}`);
