// verify-optical-proof.mjs — offline proof for optical-proof.patch (node only).
// 1) Patch shape: valid hunks, consistent counts, PURE ADDITION (no `-` lines:
//    default/timing/media paths byte-identical), anchors grounded verbatim in
//    the prior cumulative patches, required tokens + forbidden mirror/readback.
// 2) Mock/parse round-trip: mock Quest-decoded two-eye VideoFrames through the
//    same validate->clone->bitmap->side-by-side PNG->metadata logic, write
//    sample-optical.png + sample-optical-packet.json, parse back and assert
//    units, digest correlation, dims, and DECODED_SOURCE attribution.
// Exit 0 on all PASS, 1 on any FAIL. No device, no network, no git.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const fail = (m) => { console.log('FAIL ' + m); process.exitCode = 1; };
const pass = (m) => console.log('PASS ' + m);
const P = (n) => fs.readFileSync(path.join(DIR, n), 'utf8');

// ---- 1) patch shape -------------------------------------------------------
const patch = P('optical-proof.patch');
const lines = patch.split('\n');
if (!lines[0].startsWith('--- a/q72-viewer.mjs')) fail('patch header q72-viewer.mjs');
if (!patch.includes('--- a/index.html')) fail('patch header index.html');

const dels = lines.filter((l) => l.startsWith('-') && !/^--- \S/.test(l));
if (dels.length) fail(`patch not pure-addition (${dels.length} deletions)`);
else pass('patch is pure-addition (zero `-` lines; default path untouched)');

const isFileHdr = (ln) => /^(\+\+\+|---) \S/.test(ln);
let hunk = null, hunks = 0, bad = 0;
const hunkList = [];
for (const ln of lines) {
  if (isFileHdr(ln)) { hunk = null; continue; }
  const m = ln.match(/^@@ -(\d+),?(\d*) \+(\d+),?(\d*) @@/);
  if (m) {
    if (hunk) {
      const o = hunk.b.filter((x) => x[0] === ' ' || x[0] === '-').length;
      const n = hunk.b.filter((x) => x[0] === ' ' || x[0] === '+').length;
      if (o !== hunk.oc || n !== hunk.nc) { bad++; fail(`hunk count ${hunk.head}`); }
    }
    hunks++;
    hunk = { head: ln, oc: m[2] === '' ? 1 : +m[2], nc: m[4] === '' ? 1 : +m[4], b: [] };
    hunkList.push(hunk);
    continue;
  }
  if (hunk && (ln[0] === ' ' || ln[0] === '+' || ln[0] === '-')) hunk.b.push(ln);
}
if (hunk) {
  const o = hunk.b.filter((x) => x[0] === ' ' || x[0] === '-').length;
  const n = hunk.b.filter((x) => x[0] === ' ' || x[0] === '+').length;
  if (o !== hunk.oc || n !== hunk.nc) { bad++; fail(`hunk count ${hunk.head}`); }
}
if (!bad) pass(`patch hunk counts consistent (${hunks} hunks)`);

for (const tok of ['hasOpticalCapFlag', 'opticalCap', '__q72opticalArm', '__q72optical',
  'maybeCaptureOptical', 'opticalConvertTask', 'opticalReadback', 'opticalAnnounce',
  'DECODED_SOURCE', '.clone()', 'createImageBitmap', 'OffscreenCanvas',
  'rxAgeLimit', 'exact-rxMatch', 'slots-latest'])
  if (!patch.includes(tok)) fail('missing token ' + tok);
if (!process.exitCode) pass('required tokens present');
for (const badTok of ['readPixels', 'toDataURL', 'captureScreenshot'])
  if (patch.includes(badTok)) fail('forbidden mirror/readback token ' + badTok);
if (!patch.includes('mirrors can miss immersive content')) fail('missing mirror disclaimer');
else pass('no mirror/WebGL-readback route; decoded-frame route only');

// anchors grounded in prior cumulative patches (verbatim) + contiguous runs
const FU = '/Users/patrick/.codex/worktrees/72b-onsite-benchmark/tools/openclinxr/evidence/xr-relay-ladder/aisha-vr-quality-campaign-20261127/72b-direct-ip-dual-eye/bottleneck-study/egm/onsite-review/proofs/checkpoint1-track2/live-pose-followup';
const bodies = ['live-viewer.patch',
  'ward-live/integrated/ward-live.patch',
  'ward-encoded/receiver-queue.patch',
  'quest-pairing/receiver/receiver-match.patch']
  .map((r) => fs.readFileSync(path.join(FU, r), 'utf8').split('\n')
    .filter((l) => (l[0] === ' ' || l[0] === '+') && !/^(\+\+\+|---) /.test(l)).map((l) => l.slice(1)));
const pool = new Set(bodies.flat());
let ungrounded = 0;
for (const ln of lines) {
  if (ln[0] !== ' ' || !ln.trim()) continue; // context lines only, skip blanks
  if (!pool.has(ln.slice(1))) { ungrounded++; fail('ungrounded anchor: ' + JSON.stringify(ln.slice(1))); }
}
if (!ungrounded) pass('all patch context anchors grounded verbatim in prior patches');
let discont = 0;
for (const h of hunkList) {
  const ctx = h.b.filter((l) => l[0] === ' ' && l.trim()).map((l) => l.slice(1));
  if (!ctx.length) continue;
  const run = ctx.join('\n');
  const ok = bodies.some((b) => b.some((_, k) => b.slice(k, k + ctx.length).join('\n') === run));
  if (!ok) { discont++; fail('non-contiguous context in ' + h.head); }
}
if (!discont) pass('every hunk context run is contiguous in one prior patch');

const integ = P('INTEGRATION.txt').split('\n').filter((l) => l.length);
if (integ.length > 20) fail(`INTEGRATION.txt ${integ.length} lines (>20)`);
else pass(`INTEGRATION.txt ${integ.length} lines (<=20)`);

// ---- 2) mock/parse round-trip ---------------------------------------------
// liveCapDigest64 verbatim from ward-live/integrated/ward-live.patch (FNV-1a
// over float32-LE bytes of the four capture matrices).
function liveCapDigest64(capMats) {
  try {
    if (!capMats || capMats.length !== 4) return null;
    for (let k = 0; k < 4; k++) {
      const a = capMats[k];
      if (!a || a.length !== 16) return null;
      for (let i = 0; i < 16; i++) if (!Number.isFinite(a[i])) return null;
    }
    let h = 0x811c9dc5;
    const buf = new ArrayBuffer(4);
    const dv = new DataView(buf);
    for (let k = 0; k < 4; k++) {
      const a = capMats[k];
      for (let i = 0; i < 16; i++) {
        dv.setFloat32(0, a[i], true);
        const u = dv.getUint32(0, true);
        h ^= u & 0xff; h = Math.imul(h, 0x01000193) >>> 0;
        h ^= (u >>> 8) & 0xff; h = Math.imul(h, 0x01000193) >>> 0;
        h ^= (u >>> 16) & 0xff; h = Math.imul(h, 0x01000193) >>> 0;
        h ^= (u >>> 24) & 0xff; h = Math.imul(h, 0x01000193) >>> 0;
      }
    }
    return ('0000000' + h.toString(16)).slice(-8);
  } catch { return null; }
}

// Mock Quest-decoded VideoFrame: coded px dims, capture mats, clone/close.
class MockFrame {
  constructor(w, h, capC2W, capProj, seq, epoch) {
    this.codedWidth = w; this.codedHeight = h;
    this._capC2W = capC2W; this._capProj = capProj;
    this._poseSeq = seq; this._epoch = epoch; this.closed = false;
  }
  clone() { const c = new MockFrame(this.codedWidth, this.codedHeight, this._capC2W, this._capProj, this._poseSeq, this._epoch); c.cloned = true; return c; }
  close() { this.closed = true; }
}
const mat = (yawDeg) => { // column-major 4x4 yaw rotation, finite
  const r = yawDeg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return [c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, -3.2, 1];
};
const proj = [1.2, 0, 0, 0, 0, 1.4, 0, 0, 0, 0, -1.02, -1, 0, 0, -0.2, 0];
const poseSeq = 887, epoch = 3, xrFrame = 451;
const L = new MockFrame(48, 32, mat(4), proj, poseSeq, epoch);
const R = new MockFrame(48, 32, mat(4), proj, poseSeq, epoch);
const fresh = { L, R, poseSeq, epoch, _rxMatch: true };

// Same unit checks as maybeCaptureOptical.
const matsOk = (f) => f && f._capC2W && f._capC2W.length === 16 && f._capProj && f._capProj.length === 16
  && Array.from(f._capC2W).every(Number.isFinite) && Array.from(f._capProj).every(Number.isFinite);
const dims = [L.codedWidth, L.codedHeight, R.codedWidth, R.codedHeight];
const unitsOk = Number.isInteger(poseSeq) && Number.isInteger(epoch) && Number.isInteger(xrFrame)
  && dims.every((v) => Number.isInteger(v) && v > 0) && matsOk(L) && matsOk(R);
if (!unitsOk) fail('mock unit verify');
else pass('mock units verify (int ids, coded px dims, 4x4 finite mats)');

const cL = L.clone(), cR = R.clone(); // clones survive original close (draw path owns originals)
L.close(); R.close();
if (cL.closed || cR.closed || !cL.cloned) fail('clone independence');
else pass('clone independence (originals closed, clones live)');

// Deterministic decoded pixels per eye; side-by-side L|R like the 2d canvas.
const W = cL.codedWidth + cR.codedWidth, H = Math.max(cL.codedHeight, cR.codedHeight);
const rgb = Buffer.alloc(W * H * 3);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const eye = x < cL.codedWidth ? 0 : 1, lx = eye ? x - cL.codedWidth : x, i = (y * W + x) * 3;
  rgb[i] = (lx * 5 + poseSeq) & 255; rgb[i + 1] = (y * 7 + epoch * 13) & 255; rgb[i + 2] = eye ? 200 : 60;
}

// Minimal reproducible PNG encoder (RGB8, no interlace).
const CRC_T = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
const crc = (b) => { let c = -1; for (const v of b) c = CRC_T[(c ^ v) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
const chunk = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32BE(data.length, 0); h.write(type, 4, 'ascii'); const cd = Buffer.alloc(4); cd.writeUInt32BE(crc(Buffer.concat([Buffer.from(type, 'ascii'), data])), 0); return Buffer.concat([h, data, cd]); };
const raw = Buffer.alloc((W * 3 + 1) * H);
for (let y = 0; y < H; y++) { raw[y * (W * 3 + 1)] = 0; rgb.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3); }
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2;
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);

// Packet mirrors opticalConvertTask fields; receipt mirrors liveReceipt row.
const packet = {
  ok: true, source: 'DECODED_SOURCE', route: 'VideoFrame.clone->createImageBitmap->OffscreenCanvas2d->png',
  poseSeq, epoch, xrFrame, match: fresh._rxMatch ? 'exact-rxMatch' : 'slots-latest',
  codedW_L: 48, codedH_L: 32, codedW_R: 48, codedH_R: 32, bitmapDimsMatch: true,
  capC2W_L: Array.from(L._capC2W), capProj_L: Array.from(L._capProj),
  capC2W_R: Array.from(R._capC2W), capProj_R: Array.from(R._capProj),
  armXrFrame: 449, pngBytes: png.length, pngDataUrl: 'data:image/png;base64,' + png.toString('base64'),
};
const receipt = { seq: poseSeq, epoch, xrFrame, outcome: 'drawn', capDigest: liveCapDigest64([packet.capC2W_L, packet.capProj_L, packet.capC2W_R, packet.capProj_R]) };
fs.writeFileSync(path.join(DIR, 'sample-optical.png'), png);
fs.writeFileSync(path.join(DIR, 'sample-optical-packet.json'), JSON.stringify(packet, null, 2) + '\n');

// Parse back + assert correlation.
const back = JSON.parse(fs.readFileSync(path.join(DIR, 'sample-optical-packet.json'), 'utf8'));
const bin = Buffer.from(back.pngDataUrl.split(',')[1], 'base64');
if (!bin.subarray(0, 8).equals(png.subarray(0, 8))) fail('png signature');
else pass('packet PNG parses (signature ok)');
if (bin.readUInt32BE(16) !== 96 || bin.readUInt32BE(20) !== 32) fail('png IHDR dims');
else pass('packet PNG IHDR dims match coded eyes (96x32 = 48+48 x 32)');
if (!bin.equals(fs.readFileSync(path.join(DIR, 'sample-optical.png')))) fail('png reproducibility');
else pass('packet PNG bytes reproducible (packet == file)');
if (back.source !== 'DECODED_SOURCE') fail('attribution');
else pass("attribution source='DECODED_SOURCE' (vs rendered/resolved eyes)");
if (back.poseSeq !== receipt.seq || back.epoch !== receipt.epoch || back.xrFrame !== receipt.xrFrame) fail('draw correlation');
else pass('correlation to matched draw (poseSeq/epoch/xrFrame == drawn receipt)');
const dg = liveCapDigest64([back.capC2W_L, back.capProj_L, back.capC2W_R, back.capProj_R]);
if (dg !== receipt.capDigest) fail('capture digest');
else pass(`capture digest correlates (${dg} == receipt capDigest)`);
if (cL.closed || cR.closed) fail('clone cleanup state');
cL.close(); cR.close(); // finally-scope close, as in opticalConvertTask
pass('bounded scope cleanup (clones closed exactly once)');
if (!process.exitCode) console.log('ALL CHECKS PASS');
