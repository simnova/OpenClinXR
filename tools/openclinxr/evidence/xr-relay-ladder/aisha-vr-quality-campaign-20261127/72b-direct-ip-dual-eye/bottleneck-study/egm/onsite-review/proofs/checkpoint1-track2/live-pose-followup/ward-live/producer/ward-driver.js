// ward-driver.js — in-page driver for the live Ward pose producer (owned,
// producer/ only). Injected once via CDP Runtime.evaluate by ward-renderer.mjs,
// then runs detached. Data plane is page<->native direct over loopback HTTP.
//
// Per iteration (single in-flight, bounded):
//   1. GET <driver>/pose -> {seq,sample_ms,flags,yaw_deg,lcw,lp,rcw,rp} or 204.
//   2. window.lane72bWard.render({views,frame:seq}) synchronously (sealed Ward,
//      exact float32 matrices verbatim; page inverts C2W internally).
//   3. SAME TASK: crop per-eye regions via drawImage + getImageData (this is the
//      GPU-completion fence: readback blocks until this pose's draw completes).
//   4. POST <driver>/frame with X-Pose-Seq + timing headers and raw body
//      left-RGBA ++ right-RGBA (2*eyeW*eyeH*4 bytes, binary, no base64).
// Identity: pose_seq echo verified native-side before submit; any mismatch is
// counted and never submitted. No CPU markers/hashes in the sealed path.
// No WebGL internals touched (no readPixels/getContext on the sealed canvas).
'use strict';

window.__wardProducer = (() => {
  const EXPECTED_ACTOR_SHA256 =
    '772f6fcf8f1b9a06a5f1f160e867abf0dea8f671067269570b71a6d993fbd4b0';

  const state = {
    running: false,
    done: null,
    driverBase: null,
    eyeW: 0,
    eyeH: 0,
    rasterName: null,
    lastSeq: 0,
    rendered: 0,
    posted: 0,
    pollEmpty: 0,
    postErrors: 0,
    seqMismatch409: 0,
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
    // 1. Sealed Ward readiness (genuine, not assumed).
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
    // 2D scratch canvases for the render-owned same-task readback.
    const mkEye = () => {
      const c = document.createElement('canvas');
      c.width = eyeW;
      c.height = eyeH;
      return [c, c.getContext('2d', { willReadFrequently: true })];
    };
    const [cL, xL] = mkEye();
    const [cR, xR] = mkEye();

    // 2. Announce readiness to native (fail-closed on mismatch).
    const readyBody = JSON.stringify({
      t: 'ready',
      raster: stage.raster,
      eye: [eyeW, eyeH],
      canvas: [cw, ch],
      actorSha256: actorSha,
      actualSamples,
      route: stage.route,
    });
    {
      const r = await fetch(`${state.driverBase}/ready`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: readyBody,
      });
      if (!r.ok) throw new Error(`native refused ward ready: HTTP ${r.status}`);
    }

    // 3. Pose-bound loop. Sequential: at most one outstanding frame.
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
      let bytes = null;
      let tRead = tRender;
      try {
        // SAME TASK as render(): crop + readback (GPU-completion fence).
        xL.drawImage(canvas, 0, 0, eyeW, eyeH, 0, 0, eyeW, eyeH);
        const dL = xL.getImageData(0, 0, eyeW, eyeH);
        xR.drawImage(canvas, eyeW, 0, eyeW, eyeH, 0, 0, eyeW, eyeH);
        const dR = xR.getImageData(0, 0, eyeW, eyeH);
        tRead = performance.now();
        const total = dL.data.length + dR.data.length;
        bytes = new Uint8Array(total);
        bytes.set(dL.data, 0);
        bytes.set(dR.data, dL.data.length);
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
          },
          body: bytes,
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
