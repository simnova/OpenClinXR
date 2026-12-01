// ward-driver-fast.js — OPTIONAL source-capture variant for the live Ward pose
// producer (owned, fast-capture/ only). Drop-in isolated comparison vs
// producer/ward-driver.js baseline. NOT wired into baseline; baseline file
// untouched. Injected via CDP Runtime.evaluate instead of ward-driver.js when
// the coordinator wants the fast copy path.
//
// Exact same task as baseline:
//   1. GET <driver>/pose -> {seq,sample_ms,flags,yaw_deg,lcw,lp,rcw,rp} or 204.
//   2. window.lane72bWard.render({views,frame:seq}) synchronously (sealed Ward,
//      exact float32 matrices verbatim; page inverts C2W internally).
//   3. SAME TASK: single whole-atlas readPixels of the SBS atlas from the
//      EXISTING sealed canvas WebGL2 context (no new context, no 2D scratch
//      canvases, no drawImage/getImageData). This is the GPU-completion fence:
//      readPixels blocks until this pose's draw completes.
//   4. POST <driver>/frame with X-Pose-Seq + timing headers and raw body =
//      the full SBS atlas WIDTH*HEIGHT*4 bytes, native GL layout row-major
//      bottom-up (row 0 = bottom canvas row), left eye x in [0,eyeW),
//      right eye x in [eyeW,2*eyeW). Binary, no base64.
//
// Native layout contract (coordinator must branch on headers):
//   X-Layout: sbs-atlas-gl-bottom-up
//   X-Atlas: "<canvasW>x<canvasH>" (e.g. 3360x1760)
//   X-Eye: "<eyeW>x<eyeH>"
//   Body bytes = WIDTH*HEIGHT*4, RGBA8. Same byte COUNT as baseline
//   (left++right top-down) but different ORDER: whole-atlas bottom-up.
//   Native minimal edit: if X-Layout == sbs-atlas-gl-bottom-up, split body at
//   eyeW columns and flip each eye vertically before submit (see STATUS.md).
//
// Same view, same raster, same bound 4x, same loopback VT. Readiness gates
// (raster, actor sha, actualSamples==4, SBS backing store) are byte-identical
// to baseline. Ownership exact: this file only; no sealed WebGL internals
// touched beyond readPixels on the default framebuffer with bindings saved
// and restored. No CPU markers/hashes in the sealed path.
//
// preserveDrawingBuffer note: same-task readPixels is valid even when the
// sealed renderer created its context with preserveDrawingBuffer:false — the
// drawing buffer is only cleared after compositing, and we read synchronously
// in the same JS task as render(), before any await. No sealed change needed.
//
// PBO two-slot async (NOT wired; pacing change required, see STATUS.md §4):
//   frame N: bind PBO[N%2], readPixels into it (DMA, returns fast), then
//   fenceSync + flush; map PBO[(N+1)%2] from frame N-1 via clientWaitSync(0)
//   + getBufferSubData. Costs one frame of pose-to-IPC delay; loop must hold
//   two in-flight seqs. Not implemented here by design (sync first).
'use strict';

window.__wardProducer = (() => {
  const EXPECTED_ACTOR_SHA256 =
    '772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0';

  const CAPTURE_ID = 'sbs-atlas-gl-bottom-up-readpixels-v1';

  const state = {
    running: false,
    done: null,
    driverBase: null,
    eyeW: 0,
    eyeH: 0,
    canvasW: 0,
    canvasH: 0,
    rasterName: null,
    capture: CAPTURE_ID,
    lastSeq: 0,
    rendered: 0,
    posted: 0,
    pollEmpty: 0,
    postErrors: 0,
    seqMismatch409: 0,
    readPixelsErrors: 0,
    preexistingGlErrors: 0,
    lastError: null,
  };

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function start(driverBase, opts) {
    if (state.running) return { ok: false, reason: 'already-running' };
    state.driverBase = String(driverBase).replace(/\/$/, '');
    state.running = true;
    state.done = null;
    run(opts || {}).catch((e) => {
      state.lastError = String((e && e.message) || e);
      state.running = false;
      state.done = state.lastError;
    });
    return { ok: true };
  }

  async function run(opts) {
    const rasterWant = opts.raster || null;
    // 1. Sealed Ward readiness (genuine, not assumed). Identical to baseline.
    const stage = await window.lane72bWard.ready;
    const canvas = document.getElementById('view');
    const eyeW = (stage.eye && stage.eye[0]) || (stage.geometry && stage.geometry.eye && stage.geometry.eye[0]);
    const eyeH = (stage.eye && stage.eye[1]) || (stage.geometry && stage.geometry.eye && stage.geometry.eye[1]);
    if (!Number.isInteger(eyeW) || !Number.isInteger(eyeH)) throw new Error('ward receipt has no per-eye raster');
    state.eyeW = eyeW;
    state.eyeH = eyeH;
    state.rasterName = stage.raster;
    if (rasterWant && stage.raster !== rasterWant) {
      throw new Error(`ward stage raster ${stage.raster} != requested ${rasterWant}`);
    }
    const actorSha = stage.sealed && stage.sealed.actorSha256;
    if (actorSha !== EXPECTED_ACTOR_SHA256) throw new Error(`actor sha mismatch (got ${actorSha})`);
    const actualSamples = stage.sealed && stage.sealed.sourceAA && stage.sealed.sourceAA.actualSamples;
    if (actualSamples !== 4) throw new Error(`real 4x bound path not met: actualSamples=${actualSamples}`);
    const cw = canvas.width | 0;
    const ch = canvas.height | 0;
    if (cw !== eyeW * 2 || ch !== eyeH) {
      throw new Error(`ward canvas backing store ${cw}x${ch} != SBS ${eyeW * 2}x${eyeH}`);
    }
    state.canvasW = cw;
    state.canvasH = ch;

    // 2. Fast-copy GL setup: ONE webgl2 context fetch on the EXISTING sealed
    // canvas. Returns the same context THREE created (attributes fixed at
    // creation; our args are ignored after first context). Null => stop and
    // tell the operator to use the baseline driver (fail-closed, no 2D
    // fallback here: isolated comparison must not silently change paths).
    const gl = canvas.getContext('webgl2');
    if (!gl) {
      throw new Error(
        'fast-capture: no webgl2 context on sealed canvas (context type differs or unavailable); ' +
        'use baseline producer/ward-driver.js for this page'
      );
    }
    // Sanity: drawing buffer must match the SBS backing store (pixelRatio 1
    // on the loopback VT page; fail-closed on mismatch rather than guessing).
    const dbW = gl.drawingBufferWidth | 0;
    const dbH = gl.drawingBufferHeight | 0;
    if (dbW !== cw || dbH !== ch) {
      throw new Error(
        `fast-capture: drawingBuffer ${dbW}x${dbH} != canvas backing ${cw}x${ch} ` +
        `(pixelRatio/scale drift); refusing to read partial atlas`
      );
    }
    // Reused destination: one atlas-sized Uint8Array for the whole run.
    const total = cw * ch * 4;
    let pixels;
    try {
      pixels = new Uint8Array(total);
    } catch (e) {
      throw new Error(`fast-capture: atlas alloc ${total}B failed: ${(e && e.message) || e}`);
    }
    if (pixels.length !== total) throw new Error('fast-capture: atlas buffer length mismatch');

    // 3. Announce readiness to native (fail-closed on mismatch). Adds
    // capture/layout so the coordinator can branch without guessing.
    const readyBody = JSON.stringify({
      t: 'ready',
      raster: stage.raster,
      eye: [eyeW, eyeH],
      canvas: [cw, ch],
      actorSha256: actorSha,
      actualSamples,
      route: stage.route,
      capture: CAPTURE_ID,
      layout: 'sbs-atlas-gl-bottom-up',
      atlas: [cw, ch],
      bodyBytes: total,
    });
    {
      const r = await fetch(`${state.driverBase}/ready`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: readyBody,
      });
      if (!r.ok) throw new Error(`native refused ward ready: HTTP ${r.status}`);
    }

    // 4. Pose-bound loop. Sequential: at most one outstanding frame.
    // Identical polling/echo discipline to baseline.
    while (state.running) {
      let pose = null;
      try {
        const g = await fetch(`${state.driverBase}/pose`, { cache: 'no-store' });
        if (g.status === 410) break; // native shutting down
        if (g.status === 204) {
          state.pollEmpty++;
          await sleep(1);
          continue;
        }
        if (!g.ok) throw new Error(`GET /pose HTTP ${g.status}`);
        pose = await g.json();
      } catch (e) {
        state.lastError = `pose-poll: ${e && e.message ? e.message : e}`;
        await sleep(5);
        continue;
      }
      if (!pose || !Number.isInteger(pose.seq) || pose.seq <= 0) {
        await sleep(1);
        continue;
      }
      if (pose.seq <= state.lastSeq) {
        await sleep(1); // already rendered (duplicate stage); never re-POST
        continue;
      }
      const views = [
        { eye: 'left', viewMatrix: pose.lcw, projectionMatrix: pose.lp },
        { eye: 'right', viewMatrix: pose.rcw, projectionMatrix: pose.rp },
      ];
      const t0 = performance.now();
      try {
        const ret = window.lane72bWard.render({ views, frame: pose.seq });
        if (!ret || ret.frame !== pose.seq) throw new Error(`render return frame mismatch at seq ${pose.seq}`);
      } catch (e) {
        state.lastError = `render seq ${pose.seq}: ${e && e.message ? e.message : e}`;
        await sleep(2);
        continue;
      }
      const tRender = performance.now();
      // SAME TASK as render(): single whole-atlas readPixels (GPU fence).
      // No await between render() and readPixels. Bindings saved/restored.
      let tRead = tRender;
      try {
        const prevFb = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
        const prevPackBuffer = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
        const packKeys = [gl.PACK_ALIGNMENT, gl.PACK_ROW_LENGTH, gl.PACK_SKIP_PIXELS, gl.PACK_SKIP_ROWS];
        const previous = packKeys.map(key => gl.getParameter(key));
        for (let j = 0; j < 8 && gl.getError() !== gl.NO_ERROR; j++) {
          state.preexistingGlErrors++;
        }
        let err = gl.NO_ERROR;
        try {
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          packKeys.forEach((key, index) => gl.pixelStorei(key, index ? 0 : 1));
          gl.readPixels(0, 0, cw, ch, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          err = gl.getError();
        } finally {
          packKeys.forEach((key, index) => gl.pixelStorei(key, previous[index]));
          gl.bindBuffer(gl.PIXEL_PACK_BUFFER, prevPackBuffer);
          gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prevFb);
        }
        if (err !== gl.NO_ERROR) {
          state.readPixelsErrors++;
          throw new Error(`gl.readPixels glError 0x${err.toString(16)} at seq ${pose.seq}`);
        }
        tRead = performance.now();
      } catch (e) {
        state.lastError = `readback seq ${pose.seq}: ${e && e.message ? e.message : e}`;
        await sleep(2);
        continue;
      }
      try {
        const p = await fetch(`${state.driverBase}/frame`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Pose-Seq': String(pose.seq),
            'X-Render-Ms': (tRender - t0).toFixed(3),
            'X-Readback-Ms': (tRead - tRender).toFixed(3),
            'X-Layout': 'sbs-atlas-gl-bottom-up',
            'X-Atlas': `${cw}x${ch}`,
            'X-Eye': `${eyeW}x${eyeH}`,
            'X-Capture': CAPTURE_ID,
          },
          body: pixels,
        });
        if (p.status === 409) state.seqMismatch409++;
        else if (!p.ok) state.postErrors++;
        else {
          state.posted++;
          state.lastSeq = pose.seq;
        }
      } catch (e) {
        state.postErrors++;
        state.lastError = `POST frame seq ${pose.seq}: ${e && e.message ? e.message : e}`;
      }
      state.rendered++;
    }
    state.running = false;
    state.done = 'shutdown';
    return state.done;
  }

  function stop() {
    state.running = false;
  }

  function status() {
    return { ...state };
  }

  return { start, stop, status };
})();
