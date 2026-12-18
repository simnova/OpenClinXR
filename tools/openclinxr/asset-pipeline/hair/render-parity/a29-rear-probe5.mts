// A29 rear probe 5: synchronous manual render + readPixels at rear (native
// and resolved), bypassing screenshot presentation timing.
import { readFileSync } from "node:fs";
import { mkdir as mkdirP } from "node:fs/promises";
import path from "node:path";
const OUT = process.argv[2] ?? "/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r29/diag-rear-probe5";
const W = process.cwd();
const { chromium } = await import(path.join(W, "tools/openclinxr/evidence/lib/slotted-playwright.ts"));
const { spawnPortlessDevServer, stopPortlessDevServer } = await import(path.join(W, "tools/openclinxr/evidence/lib/portless-server.ts"));
await mkdirP(OUT, { recursive: true });
const server = await spawnPortlessDevServer({ filter: "@openclinxr/ui-xr", cwd: W, readyTimeoutMs: 180_000 });
const browser = await chromium.launch({ headless: true, args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, deviceScaleFactor: 1 });
  page.setDefaultTimeout(1_800_000);
  page.on("console", (m: any) => { if (m.type() === "error" || /THREE|WebGL|shader/i.test(m.text())) console.log("console", m.type(), m.text().slice(0, 500)); });
  await page.addInitScript(`(()=>{let v=0;window.__virtFreeze=false;window.__virtStep=(ms)=>{v+=ms};window.__virtNow=()=>v;performance.now=()=>v;window.__openClinXrPinMixerTimeSeconds=0;window.__openClinXrPinPhaseOffsetMs=480})()`);
  const qs = process.env.PROBE_QS || "&hairResolved=0";
  await page.goto(`${server.url}?scenarioId=ed_chest_pain_priority_v1&capture=scene-only&hair=strand&hairShading=advanced${qs}&openclinxrDeterministicCapture=1`, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction("(()=>{const e=window.__openClinXrSceneAssetEvidence;return e&&e.pendingCount===0&&e.loadedCount>0})()", undefined, { timeout: 180_000 });
  await page.waitForTimeout(6000);
  await page.evaluate(`window.__virtFreeze=true`);
  for (let i = 0; i < 12; i++) { await page.evaluate(`window.__virtStep(1000/60)`); await page.waitForTimeout(60); }
  const cam = JSON.parse(readFileSync("/Volumes/files/openclinxr-assets/store/hair-astra-2026-12-17/r27/clinic-camera-nurse-a27.json", "utf8")).rear34;
  const res: any = await page.evaluate(({ cam }: any) => {
    const scene = window.__openClinXrDebugScene;
    let renderer: any = null, strand: any = null;
    scene.traverse((o: any) => { if (o.name === "strand_hair") { let a = o; while (a.parent && !a.userData?.openClinXrAssetPath) a = a.parent; if (String(a.userData?.openClinXrAssetPath || "").includes("nurse")) strand = o; } });
    // renderer captured via scene.onBeforeRender hook used by live-clinic (__h.r pattern): trigger via debug camera hold + one RAF? Use __openClinXrDebugScene traversal impossible; grab from canvas owner: window.__h may exist only in live-clinic. Instead find renderer through strand mesh onBeforeRender closure is inaccessible; use canvas.getContext? We can render via the app's own loop by waiting; for manual render we need renderer ref: search window keys.
    const keys = Object.keys(window).filter((k) => /render|scene|debug/i.test(k));
    return { keys, hasStrand: !!strand };
  }, { cam });
  console.log("windowKeys", JSON.stringify(res).slice(0, 800));
  // Fallback approach used by live-clinic: scene.onBeforeRender capture. Set a capture hook then wait a frame.
  await page.evaluate(({ cam }: any) => {
    const c = window.__openClinXrDebugCamera.clone(false);
    c.position.set(cam.position[0], cam.position[1], cam.position[2]);
    c.quaternion.set(cam.quaternion[0], cam.quaternion[1], cam.quaternion[2], cam.quaternion[3]);
    c.fov = cam.fov; c.near = 0.02; c.aspect = 1280 / 1000; c.updateProjectionMatrix(); c.updateMatrixWorld(true);
    window.__openClinXrDebugHoldCamera = c;
    const scene = window.__openClinXrDebugScene;
    const prev = scene.onBeforeRender;
    scene.onBeforeRender = function (r: any, ...a: any[]) { window.__probeRenderer = r; return prev?.call(this, r, ...a); };
  }, { cam });
  await page.waitForTimeout(4000);
  const readback: any = await page.evaluate(({ cam }: any) => {
    const r = window.__probeRenderer;
    if (!r) return { error: "no renderer captured" };
    const scene = window.__openClinXrDebugScene;
    const c = window.__openClinXrDebugHoldCamera;
    const gl = r.getContext();
    const t0 = Date.now();
    r.render(scene, c);
    const submitMs = Date.now() - t0;
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
    const px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const doneMs = Date.now() - t0;
    let magenta = 0, black = 0, sum = [0, 0, 0];
    for (let i = 0; i < px.length; i += 4) {
      const R = px[i], G = px[i + 1], B = px[i + 2];
      if (R > 200 && G < 100 && B > 150) magenta++;
      if (R + G + B < 10) black++;
      sum[0] += R; sum[1] += G; sum[2] += B;
    }
    const n = px.length / 4;
    // also dump a downscaled PNG-able buffer via canvas 2d
    let meshInfo: any = null;
    scene.traverse((o: any) => {
      if (meshInfo || o.name !== "strand_hair") return;
      let a = o; while (a.parent && !a.userData?.openClinXrAssetPath) a = a.parent;
      if (!String(a.userData?.openClinXrAssetPath || "").includes("nurse")) return;
      o.traverse((m: any) => { if (!meshInfo && m.isMesh && m.material?.uniforms?.uDrawSize) meshInfo = { uDrawSize: m.material.uniforms.uDrawSize.value.toArray(), uWidthRoot: m.material.uniforms.uWidthRoot?.value, phys: m.material.uniforms.uPhysicalWidthOnly?.value }; });
    });
    return { submitMs, doneMs, w, h, magentaFrac: magenta / n, blackFrac: black / n, meanRGB: sum.map((s: number) => Math.round(s / n)), meshInfo, glError: gl.getError() };
  }, { cam });
  console.log("READBACK", JSON.stringify(readback));
  await page.screenshot({ path: path.join(OUT, "probe5-after-manual.png") });
  console.log("PROBE5_DONE", OUT);
} finally {
  await browser.close();
  await stopPortlessDevServer(server.proc);
}
